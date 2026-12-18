package dev.orcaxr.nativeapp.mcp.tools

import android.net.Uri
import dev.orcaxr.core.CadEngineBridge
import dev.orcaxr.core.ProjectDocumentInput
import dev.orcaxr.core.StagedPayload
import java.nio.ByteBuffer
import java.nio.ByteOrder
import dev.orcaxr.nativeapp.mcp.McpAuth
import dev.orcaxr.nativeapp.mcp.McpContext
import dev.orcaxr.nativeapp.mcp.McpJson
import dev.orcaxr.nativeapp.mcp.McpLogBuffer
import dev.orcaxr.nativeapp.mcp.McpServer
import dev.orcaxr.nativeapp.mcp.McpToolRegistry
import dev.orcaxr.nativeapp.mcp.McpToolResult
import dev.orcaxr.nativeapp.project.DropIntake
import dev.orcaxr.nativeapp.project.ProjectModel
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Full 5-tool MCP modeling suite:
 * - `model_import` (Phase 0: upload_handle / content:// URI / <= 4 MiB inline base64)
 * - `model_draft` (Phase 3: isolated CAD evaluation via `CadEngineBridge`)
 * - `model_commit` (Phase 3: single undoable commit + conflict protection)
 * - `model_update_params` (Phase 3: absolute/delta parameter update + on-device AI support)
 * - `model_inspect` (Phase 3: compact measurements, <= 64 KiB Z-section SVG, read-only confirmation polling)
 */
object ModelingTools {

    const val MAX_INLINE_IMPORT_BYTES = 4 * 1024 * 1024 // 4 MiB
    const val CONFIRMATION_TTL_MS = 60_000L
    const val MAX_SVG_BYTES = 64 * 1024

    const val CLASSIFICATION_STATIC_MESH = "static_mesh"
    const val CLASSIFICATION_BREP_BAKED = "imported_brep_baked"
    const val CLASSIFICATION_PARAMETRIC_ATTACHED = "parametric_recipe_attached"

    enum class OverrideDecision { OVERWRITE, FORK_NEW_OBJECT, CANCEL }

    data class ParametricConflictInfo(
        val hasConflicts: Boolean,
        val paintedChannels: List<String> = emptyList(),
        val paintedTriangleCount: Int = 0,
        val modifiedBodyTags: List<String> = emptyList(),
        val missingBodyTags: List<String> = emptyList(),
        val addedNonParametricVolumes: List<String> = emptyList(),
        val paintHash: String = "",
    )

    data class PendingOverrideConfirmation(
        val confirmationId: String,
        val objectId: String,
        val objectName: String,
        val draftId: String,
        val conflict: ParametricConflictInfo,
        val expectedRevision: Long?,
        val createdAtMs: Long,
        val status: String = "pending",
        val resultObjectId: String? = null,
    )

    data class CommittedParametricObject(
        val objectId: String,
        val name: String,
        val revision: Long,
        val recipeJson: String,
        val params: Map<String, Double>,
        val paramBounds: Map<String, Pair<Double?, Double?>>,
        val conflict: ParametricConflictInfo,
        val inspection: Map<String, Any?> = emptyMap(),
    )

    data class CommitDraftOutcome(
        val objectId: String,
        val revision: Long,
        val forked: Boolean = false,
        val detached: Boolean = false,
    )

    /**
     * Enforces max-1 pending human override confirmation per project session with `60 s` TTL,
     * read-only status polling (`model_inspect(confirmation_id)`), and mandatory revision +
     * `paint_hash` re-verification on human UI tap. Zero MCP-callable approval bypass exists.
     */
    class OverrideCoordinator(
        private val clockMs: () -> Long = { System.currentTimeMillis() },
        private val ttlMs: Long = CONFIRMATION_TTL_MS,
        onUiChange: (PendingOverrideConfirmation?) -> Unit = {},
    ) {
        private val lock = Any()
        @Volatile
        private var uiChangeListener: (PendingOverrideConfirmation?) -> Unit = onUiChange
        private var active: PendingOverrideConfirmation? = null
        private val settled = LinkedHashMap<String, PendingOverrideConfirmation>(8, 0.75f, false)

        fun setUiListener(listener: (PendingOverrideConfirmation?) -> Unit) {
            val current = synchronized(lock) {
                uiChangeListener = listener
                expireIfNeededLocked()
                active
            }
            listener(current)
        }

        private fun notifyUi(pending: PendingOverrideConfirmation?) {
            uiChangeListener(pending)
        }

        fun currentPending(): PendingOverrideConfirmation? = synchronized(lock) {
            expireIfNeededLocked()
            active
        }

        fun request(
            objectId: String,
            objectName: String,
            draftId: String,
            conflict: ParametricConflictInfo,
            expectedRevision: Long?,
        ): PendingOverrideConfirmation? = synchronized(lock) {
            expireIfNeededLocked()
            if (active != null) return null
            val pending = PendingOverrideConfirmation(
                confirmationId = UUID.randomUUID().toString(),
                objectId = objectId,
                objectName = objectName,
                draftId = draftId,
                conflict = conflict,
                expectedRevision = expectedRevision,
                createdAtMs = clockMs(),
                status = "pending",
            )
            active = pending
            notifyUi(pending)
            pending
        }

        fun pollReadOnly(confirmationId: String): PendingOverrideConfirmation? = synchronized(lock) {
            expireIfNeededLocked()
            val cur = active
            if (cur != null && cur.confirmationId == confirmationId) return cur
            settled[confirmationId]
        }

        fun resolveFromHumanUi(
            confirmationId: String,
            decision: OverrideDecision,
            currentRevision: Long?,
            currentPaintHash: String?,
            executor: (PendingOverrideConfirmation, OverrideDecision) -> String?,
        ): PendingOverrideConfirmation? {
            val pending = synchronized(lock) {
                expireIfNeededLocked()
                val cur = active
                if (cur == null || cur.confirmationId != confirmationId) return null
                active = null
                notifyUi(null)
                cur
            }

            val finalState = when (decision) {
                OverrideDecision.CANCEL -> pending.copy(status = "declined")
                OverrideDecision.OVERWRITE, OverrideDecision.FORK_NEW_OBJECT -> {
                    val revisionDrifted =
                        pending.expectedRevision != null && currentRevision != null && pending.expectedRevision != currentRevision
                    val hashDrifted =
                        pending.conflict.paintHash.isNotEmpty() &&
                            currentPaintHash != null &&
                            pending.conflict.paintHash != currentPaintHash
                    if (revisionDrifted || hashDrifted) {
                        pending.copy(status = "stale")
                    } else {
                        val resultingId = executor(pending, decision)
                        pending.copy(
                            status = if (decision == OverrideDecision.OVERWRITE) "approved_overwrite" else "approved_fork",
                            resultObjectId = resultingId,
                        )
                    }
                }
            }

            synchronized(lock) {
                while (settled.size >= 8) {
                    val first = settled.keys.firstOrNull() ?: break
                    settled.remove(first)
                }
                settled[confirmationId] = finalState
            }
            return finalState
        }

        fun clear() = synchronized(lock) {
            active = null
            settled.clear()
            notifyUi(null)
        }

        private fun expireIfNeededLocked() {
            val cur = active ?: return
            if (clockMs() - cur.createdAtMs > ttlMs) {
                val expired = cur.copy(status = "expired")
                active = null
                settled[cur.confirmationId] = expired
                notifyUi(null)
            }
        }
    }

    data class ImportExecutionResult(
        val objectIds: List<String>,
        val classification: String,
        val editableParams: Boolean,
        val maxDimensionMm: Double?,
        val minDimensionMm: Double?,
        val bedWidthMm: Double,
        val bedDepthMm: Double,
        val bedHeightMm: Double?,
        val printability: Map<String, Any?>?,
        val notices: List<String> = emptyList(),
    )

    interface ImportBackend {
        fun consumeUpload(handle: String): McpServer.StagedUpload?
        suspend fun importFromFile(file: File, filename: String, targetPlateId: String?): ImportExecutionResult
        suspend fun importFromBytes(bytes: ByteArray, filename: String, targetPlateId: String?): ImportExecutionResult
        suspend fun importFromContentUri(uriString: String, filenameOverride: String?, targetPlateId: String?): ImportExecutionResult
    }

    interface ParametricBackend {
        fun isParametricEnabled(): Boolean
        fun currentRevision(): Long
        fun evaluateDraft(
            draftId: String,
            recipeJson: String,
            paramsJson: String,
            sectionZMm: Double,
            localPriority: Boolean,
        ): CadEngineBridge.DraftEvaluation
        fun getDraft(draftId: String): CadEngineBridge.DraftEvaluation?
        fun findParametricObject(objectId: String?): CommittedParametricObject?
        fun listParametricObjects(): List<CommittedParametricObject>
        fun commitDraft(
            draft: CadEngineBridge.DraftEvaluation,
            name: String?,
            targetObjectId: String?,
            allowOverride: Boolean,
            filamentRoleMap: Map<String, String>,
        ): CommitDraftOutcome
        fun detachParametricObject(objectId: String): CommitDraftOutcome
        fun auditDraftPrintability(draft: CadEngineBridge.DraftEvaluation, targetPlateId: String?): Map<String, Any?>
    }

    private class LiveImportBackend(
        private val context: McpContext,
        private val serverProvider: () -> McpServer?,
    ) : ImportBackend {
        override fun consumeUpload(handle: String): McpServer.StagedUpload? =
            serverProvider()?.consumeUpload(handle)

        override suspend fun importFromFile(file: File, filename: String, targetPlateId: String?): ImportExecutionResult {
            val project = context.project ?: throw IllegalStateException("Project workspace is not available.")
            val input = object : ProjectDocumentInput {
                override val reportedLength: Long = file.length()
                override fun openInput(): InputStream = FileInputStream(file)
            }
            return executeOnProject(project, filename, input, targetPlateId)
        }

        override suspend fun importFromBytes(bytes: ByteArray, filename: String, targetPlateId: String?): ImportExecutionResult {
            val project = context.project ?: throw IllegalStateException("Project workspace is not available.")
            val input = object : ProjectDocumentInput {
                override val reportedLength: Long = bytes.size.toLong()
                override fun openInput(): InputStream = ByteArrayInputStream(bytes)
            }
            return executeOnProject(project, filename, input, targetPlateId)
        }

        override suspend fun importFromContentUri(
            uriString: String,
            filenameOverride: String?,
            targetPlateId: String?,
        ): ImportExecutionResult {
            val project = context.project ?: throw IllegalStateException("Project workspace is not available.")
            val uri = Uri.parse(uriString)
            val (resolvedName, input) = project.openContentDocumentForMcp(uri)
            val filename = filenameOverride?.takeIf { it.isNotBlank() } ?: resolvedName
            return executeOnProject(project, filename, input, targetPlateId)
        }

        private fun executeOnProject(
            project: ProjectModel,
            filename: String,
            input: ProjectDocumentInput,
            targetPlateId: String?,
        ): ImportExecutionResult {
            val report = project.importExternalModelForMcp(filename, input, targetPlateId).get()
            val classification = classifyFormat(report.extension, hasParametricBinding = false)
            val summary = report.printability
            val printabilityMap = summary?.let { s ->
                mapOf(
                    "ready_to_slice" to s.readyToSlice,
                    "object_count" to s.objectCount,
                    "facet_count" to s.facetCount,
                    "overhang_percent" to s.overhangPercent,
                    "severe_overhang_percent" to s.severeOverhangPercent,
                    "thin_feature_count" to s.thinFeatureCount,
                    "min_feature_thickness_mm" to s.minFeatureThicknessMm,
                    "bed_contact_area_mm2" to s.bedContactAreaMm2,
                    "tallest_object_mm" to s.tallestObjectMm,
                    "floating_part_count" to s.floatingPartCount,
                )
            }
            return ImportExecutionResult(
                objectIds = report.objectIds,
                classification = classification,
                editableParams = classification == CLASSIFICATION_PARAMETRIC_ATTACHED,
                maxDimensionMm = summary?.tallestObjectMm,
                minDimensionMm = summary?.minFeatureThicknessMm,
                bedWidthMm = report.bed.widthMm,
                bedDepthMm = report.bed.depthMm,
                bedHeightMm = report.bed.printableHeightMm ?: report.bed.volumeMm?.maxMm?.getOrNull(2),
                printability = printabilityMap,
            )
        }
    }

    private class LiveParametricBackend(
        private val context: McpContext,
        private val authProvider: () -> McpAuth?,
        private val cadBridge: CadEngineBridge,
    ) : ParametricBackend {
        private val committedRecords = java.util.concurrent.ConcurrentHashMap<String, CommittedParametricObject>()

        override fun isParametricEnabled(): Boolean = authProvider()?.parametricEnabled ?: true

        override fun currentRevision(): Long = context.project?.view?.revision?.revision ?: 0L

        override fun evaluateDraft(
            draftId: String,
            recipeJson: String,
            paramsJson: String,
            sectionZMm: Double,
            localPriority: Boolean,
        ): CadEngineBridge.DraftEvaluation =
            cadBridge.evaluateDraft(draftId, recipeJson, paramsJson, sectionZMm, localPriority)
                .get(CadEngineBridge.DEFAULT_DEADLINE_MS + 1_000L, TimeUnit.MILLISECONDS)

        override fun getDraft(draftId: String): CadEngineBridge.DraftEvaluation? = cadBridge.getDraft(draftId)

        override fun findParametricObject(objectId: String?): CommittedParametricObject? {
            if (!objectId.isNullOrBlank()) return committedRecords[objectId]
            return if (committedRecords.size == 1) committedRecords.values.first() else null
        }

        override fun listParametricObjects(): List<CommittedParametricObject> = committedRecords.values.toList()

        fun clearCommitted() {
            committedRecords.clear()
        }

        override fun commitDraft(
            draft: CadEngineBridge.DraftEvaluation,
            name: String?,
            targetObjectId: String?,
            allowOverride: Boolean,
            filamentRoleMap: Map<String, String>,
        ): CommitDraftOutcome {
            val meta = McpJson.parseObject(draft.metadataJson) ?: emptyMap()
            val recipeMap = McpJson.parseObject(draft.recipeJson) ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val resolvedParams = (meta["resolvedParams"] as? Map<String, Any?>)
                ?.mapValues { (_, v) -> (v as? Number)?.toDouble() ?: 0.0 }
                ?: emptyMap()
            val bounds = extractParamBounds(recipeMap)
            @Suppress("UNCHECKED_CAST")
            val inspection = (meta["inspection"] as? Map<String, Any?>) ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val bodyMetas = (inspection["bodies"] as? List<Map<String, Any?>>)
                ?: (meta["bodies"] as? List<Map<String, Any?>>)
                ?: emptyList()
            val recipeHash = (meta["recipeHash"] as? String) ?: ""

            val id = targetObjectId ?: UUID.randomUUID().toString()
            val displayName = name ?: (recipeMap["name"] as? String) ?: "Parametric Model"
            var nextRev = currentRevision() + 1L

            val project = context.project
            if (project != null && draft.bodies.isNotEmpty()) {
                val payloads = mutableListOf<StagedPayload>()
                val volumeRecords = mutableListOf<Map<String, Any?>>()
                val bakedVolumes = mutableListOf<Map<String, Any?>>()
                for ((idx, body) in draft.bodies.withIndex()) {
                    val bMeta = bodyMetas.getOrNull(idx) ?: emptyMap()
                    val bodyTag = (bMeta["bodyTag"] as? String)?.takeIf { it.isNotBlank() } ?: "body_$idx"
                    val bodyName = (bMeta["name"] as? String)?.takeIf { it.isNotBlank() } ?: bodyTag
                    val role = when ((bMeta["role"] as? String)?.lowercase()) {
                        "modifier", "parameter-modifier" -> "parameter-modifier"
                        "negative_volume", "negative-volume" -> "negative-volume"
                        "support_enforcer", "support-enforcer" -> "support-enforcer"
                        "support_blocker", "support-blocker" -> "support-blocker"
                        else -> "model"
                    }
                    val filamentRole = bMeta["filamentRole"] as? String
                    val filamentId = if (role == "negative-volume") {
                        null
                    } else {
                        filamentRole?.let { filamentRoleMap[it] }
                    }
                    val assetId = UUID.randomUUID().toString()
                    val encoded = encodeIndexedMeshPayload(assetId, body.positions, body.indices)
                    payloads.add(encoded.payload)
                    val vol = linkedMapOf<String, Any?>(
                        "id" to UUID.randomUUID().toString(),
                        "name" to bodyName,
                        "role" to role,
                        "transform" to identityTransformMap(),
                        "source" to mapOf(
                            "assetId" to assetId,
                            "triangleCount" to (body.indices.size / 3),
                            "topologyRevision" to 0,
                        ),
                        "annotations" to mapOf(
                            "topologyRevision" to 0,
                            "color" to emptyList<Any?>(),
                            "support" to emptyList<Any?>(),
                            "seam" to emptyList<Any?>(),
                            "fuzzySkin" to emptyList<Any?>(),
                            "brim" to emptyList<Any?>(),
                        ),
                        "config" to emptyMap<String, Any?>(),
                        "extensionData" to mapOf(
                            "orcaxr.parametricBodyTag" to bodyTag,
                        ),
                    )
                    if (!filamentId.isNullOrBlank()) {
                        vol["filamentId"] = filamentId
                    }
                    volumeRecords.add(vol)
                    bakedVolumes.add(
                        linkedMapOf<String, Any?>(
                            "bodyTag" to bodyTag,
                            "assetId" to assetId,
                            "assetDigest" to encoded.digest,
                            "topologyRevision" to 0,
                            "role" to role,
                        ),
                    )
                }

                val bindingPayload = linkedMapOf<String, Any?>(
                    "schemaVersion" to 1,
                    "recipeHash" to recipeHash,
                    "recipe" to recipeMap,
                    "params" to resolvedParams,
                    "engine" to mapOf("backend" to "manifold-rust", "version" to "0.19.8"),
                    "bakedVolumes" to bakedVolumes,
                )
                val bed = project.view.bed
                val objectRecord = linkedMapOf<String, Any?>(
                    "id" to id,
                    "name" to displayName,
                    "volumes" to volumeRecords,
                    "instances" to listOf(
                        mapOf(
                            "id" to UUID.randomUUID().toString(),
                            "printable" to true,
                            "transform" to mapOf(
                                "translationMm" to listOf(bed.widthMm / 2.0, bed.depthMm / 2.0, 0.0),
                                "rotation" to listOf(0.0, 0.0, 0.0, 1.0),
                                "scale" to listOf(1.0, 1.0, 1.0),
                            ),
                        ),
                    ),
                    "config" to emptyMap<String, Any?>(),
                    "layerRanges" to emptyList<Any?>(),
                    "extensionData" to mapOf(
                        "orcaxr.parametric.v1" to bindingPayload,
                    ),
                )
                val committedRev = project.upsertParametricObjectForMcp(
                    objectJson = McpJson.stringify(objectRecord),
                    payloads = payloads,
                    replaceObjectId = targetObjectId,
                    allowOverride = allowOverride,
                ).get(15, TimeUnit.SECONDS)
                if (committedRev != null) {
                    nextRev = committedRev
                }
            }

            committedRecords[id] = CommittedParametricObject(
                objectId = id,
                name = displayName,
                revision = nextRev,
                recipeJson = draft.recipeJson,
                params = resolvedParams,
                paramBounds = bounds,
                conflict = ParametricConflictInfo(hasConflicts = false),
                inspection = inspection,
            )
            return CommitDraftOutcome(objectId = id, revision = nextRev, forked = targetObjectId == null)
        }

        override fun detachParametricObject(objectId: String): CommitDraftOutcome {
            var nextRev = currentRevision() + 1L
            val project = context.project
            if (project != null) {
                val detachedRev = project.detachParametricObjectForMcp(objectId).get(15, TimeUnit.SECONDS)
                if (detachedRev != null) nextRev = detachedRev
            }
            committedRecords.remove(objectId)
            return CommitDraftOutcome(objectId = objectId, revision = nextRev, detached = true)
        }

        override fun auditDraftPrintability(
            draft: CadEngineBridge.DraftEvaluation,
            targetPlateId: String?,
        ): Map<String, Any?> {
            val bed = context.project?.view?.bed
            val meta = McpJson.parseObject(draft.metadataJson) ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val inspection = meta["inspection"] as? Map<String, Any?> ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val sizeMm = (inspection["sizeMm"] as? List<Any?>)?.map { (it as? Number)?.toDouble() ?: 0.0 }
                ?: listOf(0.0, 0.0, 0.0)
            val bedW = bed?.widthMm ?: 250.0
            val bedD = bed?.depthMm ?: 250.0
            val bedH = bed?.printableHeightMm ?: 250.0
            val fits = sizeMm.getOrElse(0) { 0.0 } <= bedW + 0.05 &&
                sizeMm.getOrElse(1) { 0.0 } <= bedD + 0.05 &&
                sizeMm.getOrElse(2) { 0.0 } <= bedH + 0.05
            return mapOf(
                "fits_build_volume" to fits,
                "bed_width_mm" to bedW,
                "bed_depth_mm" to bedD,
                "bed_height_mm" to bedH,
                "thin_wall_threshold_mm" to 0.84,
            )
        }
    }

    internal data class EncodedIndexedMesh(val payload: StagedPayload, val digest: String)

    private fun identityTransformMap(): Map<String, Any?> = mapOf(
        "translationMm" to listOf(0.0, 0.0, 0.0),
        "rotation" to listOf(0.0, 0.0, 0.0, 1.0),
        "scale" to listOf(1.0, 1.0, 1.0),
    )

    internal fun encodeIndexedMeshPayload(
        assetId: String,
        positions: FloatArray,
        indices: IntArray,
    ): EncodedIndexedMesh {
        val posBytes = positions.size * 4
        val idxBytes = indices.size * 4
        val totalBytes = posBytes + idxBytes
        val buf = ByteBuffer.allocate(totalBytes).order(ByteOrder.LITTLE_ENDIAN)
        for (p in positions) buf.putFloat(p)
        for (i in indices) buf.putInt(i)
        val raw = buf.array()
        var hash = -0x340d631b7bdddcdbL // 0xcbf29ce484222325u64
        val prime = 0x100000001b3L
        for (b in raw) {
            hash = (hash xor (b.toLong() and 0xffL)) * prime
        }
        val digest = "fnv1a64:" + java.lang.Long.toUnsignedString(hash, 16).padStart(16, '0')
        val descriptor = linkedMapOf<String, Any?>(
            "id" to assetId,
            "kind" to "mesh",
            "digest" to digest,
            "byteLength" to totalBytes,
            "mediaType" to "application/vnd.orcaxr.indexed-mesh",
            "mesh" to mapOf(
                "positions" to mapOf(
                    "byteOffset" to 0,
                    "byteLength" to posBytes,
                    "componentType" to "float32",
                    "componentCount" to 3,
                    "count" to (positions.size / 3),
                ),
                "indices" to mapOf(
                    "byteOffset" to posBytes,
                    "byteLength" to idxBytes,
                    "componentType" to "uint32",
                    "componentCount" to 1,
                    "count" to indices.size,
                ),
                "triangleCount" to (indices.size / 3),
            ),
        )
        return EncodedIndexedMesh(StagedPayload(McpJson.stringify(descriptor), raw), digest)
    }

    /** Shared live CAD bridge & override coordinator owned by the Android MCP host. */
    val liveCadBridge: CadEngineBridge by lazy { CadEngineBridge() }

    /**
     * Evaluates a static parametric recipe JSON through [liveCadBridge] and commits
     * the baked body(ies) into [project] as a parametric `ProjectObject` carrying
     * inline `orcaxr.parametric.v1` extension metadata.
     */
    internal fun commitRecipeToProject(
        project: dev.orcaxr.nativeapp.project.ProjectModel,
        recipeJson: String,
    ): Long? {
        val draftId = "wave-coupon-${UUID.randomUUID()}"
        val draft = liveCadBridge.evaluateDraft(draftId, recipeJson, "{}", Double.NaN, localPriority = true)
            .get(CadEngineBridge.DEFAULT_DEADLINE_MS + 1_000L, TimeUnit.MILLISECONDS)
        if (draft.bodies.isEmpty()) {
            throw IllegalStateException("Recipe produced no printable geometry.")
        }
        val meta = McpJson.parseObject(draft.metadataJson) ?: emptyMap()
        val recipeMap = McpJson.parseObject(draft.recipeJson) ?: emptyMap()
        @Suppress("UNCHECKED_CAST")
        val resolvedParams = (meta["resolvedParams"] as? Map<String, Any?>)
            ?.mapValues { (_, v) -> (v as? Number)?.toDouble() ?: 0.0 }
            ?: emptyMap()
        @Suppress("UNCHECKED_CAST")
        val inspection = (meta["inspection"] as? Map<String, Any?>) ?: emptyMap()
        @Suppress("UNCHECKED_CAST")
        val bodyMetas = (inspection["bodies"] as? List<Map<String, Any?>>)
            ?: (meta["bodies"] as? List<Map<String, Any?>>)
            ?: emptyList()
        val recipeHash = (meta["recipeHash"] as? String) ?: ""
        val displayName = (recipeMap["name"] as? String) ?: "Wave Overhang Test Coupon"

        val payloads = mutableListOf<StagedPayload>()
        val volumeRecords = mutableListOf<Map<String, Any?>>()
        val bakedVolumes = mutableListOf<Map<String, Any?>>()
        for ((idx, body) in draft.bodies.withIndex()) {
            val bMeta = bodyMetas.getOrNull(idx) ?: emptyMap()
            val bodyTag = (bMeta["bodyTag"] as? String)?.takeIf { it.isNotBlank() } ?: "body_$idx"
            val bodyName = (bMeta["name"] as? String)?.takeIf { it.isNotBlank() } ?: bodyTag
            val assetId = UUID.randomUUID().toString()
            val encoded = encodeIndexedMeshPayload(assetId, body.positions, body.indices)
            payloads.add(encoded.payload)
            volumeRecords.add(
                linkedMapOf(
                    "id" to UUID.randomUUID().toString(),
                    "name" to bodyName,
                    "role" to "model",
                    "transform" to identityTransformMap(),
                    "source" to mapOf(
                        "assetId" to assetId,
                        "triangleCount" to (body.indices.size / 3),
                        "topologyRevision" to 0,
                    ),
                    "annotations" to mapOf(
                        "topologyRevision" to 0,
                        "color" to emptyList<Any?>(),
                        "support" to emptyList<Any?>(),
                        "seam" to emptyList<Any?>(),
                        "fuzzySkin" to emptyList<Any?>(),
                        "brim" to emptyList<Any?>(),
                    ),
                    "config" to emptyMap<String, Any?>(),
                    "extensionData" to mapOf("orcaxr.parametricBodyTag" to bodyTag),
                ),
            )
            bakedVolumes.add(
                linkedMapOf(
                    "bodyTag" to bodyTag,
                    "assetId" to assetId,
                    "assetDigest" to encoded.digest,
                    "topologyRevision" to 0,
                    "role" to "model",
                ),
            )
        }
        val bindingPayload = linkedMapOf<String, Any?>(
            "schemaVersion" to 1,
            "recipeHash" to recipeHash,
            "recipe" to recipeMap,
            "params" to resolvedParams,
            "engine" to mapOf("backend" to "manifold-rust", "version" to "0.19.8"),
            "bakedVolumes" to bakedVolumes,
        )
        val bed = project.view.bed
        val objectRecord = linkedMapOf<String, Any?>(
            "id" to UUID.randomUUID().toString(),
            "name" to displayName,
            "volumes" to volumeRecords,
            "instances" to listOf(
                mapOf(
                    "id" to UUID.randomUUID().toString(),
                    "printable" to true,
                    "transform" to mapOf(
                        "translationMm" to listOf(bed.widthMm / 2.0, bed.depthMm / 2.0, 0.0),
                        "rotation" to listOf(0.0, 0.0, 0.0, 1.0),
                        "scale" to listOf(1.0, 1.0, 1.0),
                    ),
                ),
            ),
            "config" to emptyMap<String, Any?>(),
            "layerRanges" to emptyList<Any?>(),
            "extensionData" to mapOf("orcaxr.parametric.v1" to bindingPayload),
        )
        return project.upsertParametricObjectForMcp(
            objectJson = McpJson.stringify(objectRecord),
            payloads = payloads,
            replaceObjectId = null,
            allowOverride = false,
        ).get(15, TimeUnit.SECONDS)
    }
    val liveOverrideCoordinator: OverrideCoordinator = OverrideCoordinator()
    @Volatile
    private var liveParametricBackend: LiveParametricBackend? = null

    fun attachOverrideUiListener(onPendingChange: (PendingOverrideConfirmation?) -> Unit) {
        liveOverrideCoordinator.setUiListener(onPendingChange)
    }

    fun resolvePendingParametricOverride(decision: OverrideDecision): PendingOverrideConfirmation? {
        val pending = liveOverrideCoordinator.currentPending() ?: return null
        val backend = liveParametricBackend
        val existing = backend?.findParametricObject(pending.objectId)
        val currentRev = backend?.currentRevision()
        val currentPaintHash = existing?.conflict?.paintHash
        return liveOverrideCoordinator.resolveFromHumanUi(
            confirmationId = pending.confirmationId,
            decision = decision,
            currentRevision = currentRev,
            currentPaintHash = currentPaintHash,
        ) { req, choice ->
            val draft = backend?.getDraft(req.draftId) ?: return@resolveFromHumanUi null
            when (choice) {
                OverrideDecision.OVERWRITE -> backend.commitDraft(
                    draft = draft,
                    name = req.objectName,
                    targetObjectId = req.objectId,
                    allowOverride = true,
                    filamentRoleMap = emptyMap(),
                ).objectId
                OverrideDecision.FORK_NEW_OBJECT -> backend.commitDraft(
                    draft = draft,
                    name = "${req.objectName} (Fork)",
                    targetObjectId = null,
                    allowOverride = false,
                    filamentRoleMap = emptyMap(),
                ).objectId
                OverrideDecision.CANCEL -> null
            }
        }
    }

    fun clearParametricState() {
        liveCadBridge.clearDrafts()
        liveOverrideCoordinator.clear()
        liveParametricBackend?.clearCommitted()
    }

    fun hasParametricObjects(): Boolean =
        liveParametricBackend?.listParametricObjects()?.isNotEmpty() == true

    /**
     * Builds a bounded (`<= 800` chars) `PARAMETRIC OBJECT:` summary for the on-device AI
     * prompt (`OrcaAiAssistant.kt`), targeting [selectedObjectId] or the sole parametric object.
     */
    fun activeParametricSummaryForAi(selectedObjectId: String? = null): String? {
        val target = liveParametricBackend?.findParametricObject(selectedObjectId) ?: return null
        return formatParametricSummaryForAi(target)
    }

    internal fun formatParametricSummaryForAi(target: CommittedParametricObject, maxChars: Int = 800): String {
        val header = "PARAMETRIC OBJECT: id=${target.objectId} name=\"${target.name}\" params: "
        val sb = StringBuilder(header)
        val sortedKeys = target.params.keys.sorted()
        var first = true
        for (k in sortedKeys) {
            val v = target.params[k] ?: continue
            val bounds = target.paramBounds[k]
            val range = if (bounds != null && (bounds.first != null || bounds.second != null)) {
                " [${bounds.first ?: "-inf"}..${bounds.second ?: "inf"}]"
            } else {
                ""
            }
            val token = (if (first) "" else ", ") + "$k=$v$range"
            if (sb.length + token.length > maxChars - 3) {
                sb.append("...")
                break
            }
            sb.append(token)
            first = false
        }
        return if (sb.length <= maxChars) sb.toString() else sb.substring(0, maxChars)
    }

    fun classifyFormat(extension: String, hasParametricBinding: Boolean): String = when {
        hasParametricBinding -> CLASSIFICATION_PARAMETRIC_ATTACHED
        extension == "step" || extension == "stp" -> CLASSIFICATION_BREP_BAKED
        else -> CLASSIFICATION_STATIC_MESH
    }

    fun isForbiddenRawPath(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return false
        if (trimmed.startsWith("content://", ignoreCase = true)) return false
        return trimmed.startsWith("/") ||
            trimmed.startsWith("\\") ||
            trimmed.startsWith("file:", ignoreCase = true) ||
            trimmed.contains("..") ||
            Regex("^[A-Za-z]:[\\\\/]").containsMatchIn(trimmed)
    }

    fun unitRangeWarnings(
        extension: String,
        minDimensionMm: Double?,
        maxDimensionMm: Double?,
        bedWidthMm: Double,
        bedDepthMm: Double,
        bedHeightMm: Double?,
    ): List<String> {
        val warnings = mutableListOf<String>()
        val isUnitless = extension == "stl" || extension == "obj"
        if (isUnitless && maxDimensionMm != null && maxDimensionMm > 0.0 && maxDimensionMm < 1.0) {
            warnings.add(
                "Unitless ${extension.uppercase()} geometry is smaller than 1 mm (max dimension ${"%.3f".format(maxDimensionMm)} mm); check if source units were meters or inches.",
            )
        }
        val maxBed = maxOf(bedWidthMm, bedDepthMm, bedHeightMm ?: 0.0)
        if (maxDimensionMm != null && maxBed > 0.0 && maxDimensionMm > maxBed + 0.05) {
            warnings.add(
                "Imported model dimension (${"%.1f".format(maxDimensionMm)} mm) exceeds build volume (${"%.0f".format(bedWidthMm)}x${"%.0f".format(bedDepthMm)} mm).",
            )
        }
        if (isUnitless && minDimensionMm != null && minDimensionMm > 0.0 && minDimensionMm < 0.2) {
            warnings.add(
                "Unitless ${extension.uppercase()} contains sub-0.2 mm feature thickness (${"%.3f".format(minDimensionMm)} mm).",
            )
        }
        return warnings
    }

    fun register(
        registry: McpToolRegistry,
        context: McpContext,
        serverProvider: () -> McpServer?,
        authProvider: () -> McpAuth? = { null },
    ) {
        val parametric = LiveParametricBackend(context, authProvider, liveCadBridge)
        liveParametricBackend = parametric
        registerWithBackends(
            registry = registry,
            importBackend = LiveImportBackend(context, serverProvider),
            parametricBackend = parametric,
            overrides = liveOverrideCoordinator,
        )
    }

    fun registerWithBackend(
        registry: McpToolRegistry,
        backend: ImportBackend,
    ) {
        registerWithBackends(registry, backend, parametricBackend = null, overrides = OverrideCoordinator())
    }

    fun registerWithBackends(
        registry: McpToolRegistry,
        importBackend: ImportBackend,
        parametricBackend: ParametricBackend?,
        overrides: OverrideCoordinator = OverrideCoordinator(),
    ) {
        registry.registerTool(
            name = "model_import",
            description = "Import an external 3D model (STEP, 3MF, STL, OBJ, AMF, ZIP) onto the active plate via upload_handle, content:// URI, or small inline base64 payload.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "upload_handle" to mapOf("type" to "string", "description" to "Single-use upload handle from POST /mcp/upload."),
                    "uri" to mapOf("type" to "string", "description" to "User-granted content:// URI. Raw host paths are rejected."),
                    "filename" to mapOf("type" to "string", "description" to "Filename with format extension."),
                    "data_base64" to mapOf("type" to "string", "description" to "Inline base64 payload (<= 4 MiB decoded)."),
                    "target_plate_id" to mapOf("type" to "string", "description" to "Optional target plate ID."),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            handleModelImport(args, importBackend)
        }

        if (parametricBackend == null) return

        registry.registerTool(
            name = "model_draft",
            description = "Evaluate a Z-up mm JSON Operation Graph parametric recipe in isolation without mutating the plate or undo stack.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "recipe" to mapOf("type" to "object", "description" to "Schema-1 parametric recipe JSON object."),
                    "params" to mapOf("type" to "object", "description" to "Optional numeric parameter overrides."),
                    "draft_id" to mapOf("type" to "string", "description" to "Optional existing draft_id to update."),
                    "target_plate_id" to mapOf("type" to "string", "description" to "Optional plate ID for printability check."),
                ),
                "required" to listOf("recipe"),
                "additionalProperties" to false,
            ),
        ) { args ->
            handleModelDraft(args, parametricBackend)
        }

        registry.registerTool(
            name = "model_commit",
            description = "Commit an evaluated parametric draft onto the active plate as one undoable transaction.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "draft_id" to mapOf("type" to "string", "description" to "Draft ID returned by model_draft."),
                    "name" to mapOf("type" to "string", "description" to "Optional object display name."),
                    "target_object_id" to mapOf("type" to "string", "description" to "Existing parametric object ID to update."),
                    "base_revision" to mapOf("type" to "integer", "description" to "Expected project revision guard."),
                    "conflict_policy" to mapOf(
                        "type" to "string",
                        "enum" to listOf("refuse", "fork_new_object", "detach_parametric", "request_override"),
                    ),
                    "filament_role_map" to mapOf("type" to "object", "description" to "Map of filamentRole -> slot or filamentId."),
                ),
                "required" to listOf("draft_id"),
                "additionalProperties" to false,
            ),
        ) { args ->
            handleModelCommit(args, parametricBackend, overrides)
        }

        // Concise (<140 chars) description so Gemini Nano / LiteRT Gemma tool prompts stay compact
        registry.registerTool(
            name = "model_update_params",
            description = "Adjust named numeric parameters (params or deltas) on a parametric model and re-bake watertight geometry.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "object_id" to mapOf("type" to "string", "description" to "Optional target parametric object ID."),
                    "params" to mapOf("type" to "object", "description" to "Absolute parameter values."),
                    "deltas" to mapOf("type" to "object", "description" to "Relative parameter deltas."),
                    "base_revision" to mapOf("type" to "integer", "description" to "Optional expected revision guard."),
                    "conflict_policy" to mapOf(
                        "type" to "string",
                        "enum" to listOf("refuse", "fork_new_object", "detach_parametric", "request_override"),
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            handleModelUpdateParams(args, parametricBackend, overrides)
        }

        registry.registerTool(
            name = "model_inspect",
            description = "Inspect a parametric draft, committed parametric object, or pending override confirmation with optional Z-slice SVG.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "draft_id" to mapOf("type" to "string"),
                    "object_id" to mapOf("type" to "string"),
                    "confirmation_id" to mapOf("type" to "string"),
                    "section_z_mm" to mapOf("type" to "number"),
                    "include_recipe" to mapOf("type" to "boolean"),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            handleModelInspect(args, parametricBackend, overrides)
        }
    }

    internal suspend fun handleModelImport(
        args: Map<String, Any?>,
        backend: ImportBackend,
    ): McpToolResult {
        val uploadHandle = (args["upload_handle"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val uri = (args["uri"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val dataBase64 = (args["data_base64"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val filenameArg = (args["filename"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val targetPlateId = (args["target_plate_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }

        if (uri != null && (isForbiddenRawPath(uri) || !uri.startsWith("content://", ignoreCase = true))) {
            return diagnosticError(
                code = "raw_host_path_forbidden",
                message = "Only user-granted content:// URIs or POST /mcp/upload handles are accepted; raw host paths are forbidden.",
            )
        }
        if (filenameArg != null && (filenameArg.contains('/') || filenameArg.contains('\\') || filenameArg.contains(".."))) {
            return diagnosticError(
                code = "raw_host_path_forbidden",
                message = "filename must be a bare basename without directory traversal.",
            )
        }

        val sourceCount = listOfNotNull(uploadHandle, uri, dataBase64).size
        if (sourceCount != 1) {
            return diagnosticError("invalid_recipe", "Provide exactly one of upload_handle, uri (content://), or data_base64.")
        }

        return try {
            val result: ImportExecutionResult
            val resolvedFilename: String
            when {
                uploadHandle != null -> {
                    val staged = backend.consumeUpload(uploadHandle)
                        ?: return diagnosticError("invalid_upload_handle", "Upload handle is unknown, expired, or already consumed.")
                    staged.use { upload ->
                        resolvedFilename = filenameArg ?: upload.filename
                        validateSupportedFormat(resolvedFilename)?.let { return it }
                        result = backend.importFromFile(upload.file, resolvedFilename, targetPlateId)
                    }
                }
                uri != null -> {
                    resolvedFilename = filenameArg ?: uri.substringAfterLast('/')
                    if (filenameArg != null) validateSupportedFormat(filenameArg)?.let { return it }
                    result = backend.importFromContentUri(uri, filenameArg, targetPlateId)
                }
                else -> {
                    val b64 = dataBase64!!
                    if (filenameArg == null) {
                        return diagnosticError("invalid_recipe", "filename is required when supplying inline data_base64.")
                    }
                    validateSupportedFormat(filenameArg)?.let { return it }
                    if ((b64.length.toLong() * 3L) / 4L > MAX_INLINE_IMPORT_BYTES) {
                        return diagnosticError("payload_too_large", "Inline payload exceeds $MAX_INLINE_IMPORT_BYTES bytes; stream via POST /mcp/upload.")
                    }
                    val decoded = try {
                        Base64.getDecoder().decode(b64)
                    } catch (_: IllegalArgumentException) {
                        return diagnosticError("invalid_recipe", "data_base64 is not valid base64.")
                    }
                    if (decoded.size > MAX_INLINE_IMPORT_BYTES) {
                        return diagnosticError("payload_too_large", "Inline payload exceeds $MAX_INLINE_IMPORT_BYTES bytes; stream via POST /mcp/upload.")
                    }
                    resolvedFilename = filenameArg
                    result = backend.importFromBytes(decoded, resolvedFilename, targetPlateId)
                }
            }

            val ext = DropIntake.extension(resolvedFilename)
            val warnings = unitRangeWarnings(
                extension = ext,
                minDimensionMm = result.minDimensionMm,
                maxDimensionMm = result.maxDimensionMm,
                bedWidthMm = result.bedWidthMm,
                bedDepthMm = result.bedDepthMm,
                bedHeightMm = result.bedHeightMm,
            ) + result.notices

            McpToolResult.text(
                McpJson.stringify(
                    linkedMapOf<String, Any?>(
                        "status" to "imported",
                        "filename" to resolvedFilename,
                        "object_id" to result.objectIds.firstOrNull(),
                        "object_ids" to result.objectIds,
                        "classification" to result.classification,
                        "editable_params" to result.editableParams,
                        "warnings" to warnings,
                        "printability" to result.printability,
                    ),
                ),
            )
        } catch (e: Exception) {
            diagnosticError("unsupported_format", e.message ?: "Model import failed.")
        }
    }

    private fun handleModelDraft(
        args: Map<String, Any?>,
        backend: ParametricBackend,
    ): McpToolResult {
        if (!backend.isParametricEnabled()) {
            return diagnosticError("parametric_disabled", "Parametric CAD tools are disabled in MCP settings.")
        }
        val evalId = UUID.randomUUID().toString().substring(0, 8)
        @Suppress("UNCHECKED_CAST")
        val recipeObj = args["recipe"] as? Map<String, Any?>
            ?: return diagnosticError("invalid_recipe", "recipe must be a JSON object.")
        val recipeJson = McpJson.stringify(recipeObj)
        @Suppress("UNCHECKED_CAST")
        val paramsObj = args["params"] as? Map<String, Any?>
        val paramsJson = if (paramsObj != null) McpJson.stringify(paramsObj) else "{}"
        val draftId = (args["draft_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: "draft-$evalId"
        val targetPlateId = (args["target_plate_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }

        return try {
            val t0 = System.currentTimeMillis()
            val eval = backend.evaluateDraft(draftId, recipeJson, paramsJson, Double.NaN, localPriority = false)
            val elapsedMs = System.currentTimeMillis() - t0
            val meta = McpJson.parseObject(eval.metadataJson) ?: emptyMap()
            val printability = backend.auditDraftPrintability(eval, targetPlateId)
            McpLogBuffer.log("CAD", "eval_id=$evalId draft_id=$draftId authority=android-jni elapsed_ms=$elapsedMs bytes=${eval.totalBytes}")
            McpToolResult.text(
                McpJson.stringify(
                    linkedMapOf<String, Any?>(
                        "status" to "draft_ready",
                        "draft_id" to draftId,
                        "eval_id" to evalId,
                        "authority" to "android-jni",
                        "elapsed_ms" to elapsedMs,
                        "recipe_hash" to meta["recipeHash"],
                        "resolved_params" to meta["resolvedParams"],
                        "inspection" to meta["inspection"],
                        "printability" to printability,
                    ),
                ),
            )
        } catch (e: Throwable) {
            val cause = unwrapCause(e)
            McpLogBuffer.log("CAD", "eval_id=$evalId failed code=${cause.first}")
            diagnosticError(cause.first, cause.second)
        }
    }

    private fun handleModelCommit(
        args: Map<String, Any?>,
        backend: ParametricBackend,
        overrides: OverrideCoordinator,
    ): McpToolResult {
        if (!backend.isParametricEnabled()) {
            return diagnosticError("parametric_disabled", "Parametric CAD tools are disabled in MCP settings.")
        }
        val draftId = (args["draft_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: return diagnosticError("invalid_recipe", "draft_id is required.")
        val draft = backend.getDraft(draftId)
            ?: return diagnosticError("draft_expired", "Draft $draftId is expired or unknown; re-run model_draft.")

        val name = (args["name"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val targetObjectId = (args["target_object_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val baseRevision = (args["base_revision"] as? Number)?.toLong()
        val policy = (args["conflict_policy"] as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: "refuse"
        @Suppress("UNCHECKED_CAST")
        val roleMap = (args["filament_role_map"] as? Map<String, Any?>)
            ?.mapValues { (_, v) -> v?.toString().orEmpty() }
            ?: emptyMap()

        if (baseRevision != null && baseRevision != backend.currentRevision()) {
            return diagnosticError(
                "base_revision_mismatch",
                "Project revision ${backend.currentRevision()} does not match expected base_revision $baseRevision.",
            )
        }

        if (targetObjectId != null) {
            val existing = backend.findParametricObject(targetObjectId)
                ?: return diagnosticError("invalid_recipe", "Unknown parametric object $targetObjectId.")
            if (existing.conflict.hasConflicts) {
                return handleConflictPolicy(
                    policy = policy,
                    existing = existing,
                    draft = draft,
                    name = name,
                    filamentRoleMap = roleMap,
                    backend = backend,
                    overrides = overrides,
                )
            }
        }

        val outcome = backend.commitDraft(draft, name, targetObjectId, allowOverride = false, filamentRoleMap = roleMap)
        return McpToolResult.text(
            McpJson.stringify(
                linkedMapOf<String, Any?>(
                    "status" to "committed",
                    "object_id" to outcome.objectId,
                    "revision" to outcome.revision,
                    "draft_id" to draftId,
                ),
            ),
        )
    }

    private fun handleModelUpdateParams(
        args: Map<String, Any?>,
        backend: ParametricBackend,
        overrides: OverrideCoordinator,
    ): McpToolResult {
        if (!backend.isParametricEnabled()) {
            return diagnosticError("parametric_disabled", "Parametric CAD tools are disabled in MCP settings.")
        }
        val objectIdArg = (args["object_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val baseRevision = (args["base_revision"] as? Number)?.toLong()
        val policy = (args["conflict_policy"] as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: "refuse"

        if (baseRevision != null && baseRevision != backend.currentRevision()) {
            return diagnosticError(
                "base_revision_mismatch",
                "Project revision ${backend.currentRevision()} does not match expected base_revision $baseRevision.",
            )
        }

        val existing = backend.findParametricObject(objectIdArg)
            ?: return diagnosticError(
                "invalid_recipe",
                if (objectIdArg == null) {
                    "No parametric object selected (or multiple parametric objects on plate); specify object_id."
                } else {
                    "Unknown parametric object $objectIdArg."
                },
            )

        val mergedParams = existing.params.toMutableMap()
        @Suppress("UNCHECKED_CAST")
        val deltas = args["deltas"] as? Map<String, Any?>
        if (deltas != null) {
            for ((k, v) in deltas) {
                val delta = (v as? Number)?.toDouble()
                    ?: return diagnosticError("expression_error", "Delta for `$k` must be numeric.")
                val cur = mergedParams[k]
                    ?: return diagnosticError("invalid_recipe", "Unknown parameter `$k`.")
                mergedParams[k] = cur + delta
            }
        }
        @Suppress("UNCHECKED_CAST")
        val absParams = args["params"] as? Map<String, Any?>
        if (absParams != null) {
            for ((k, v) in absParams) {
                val num = (v as? Number)?.toDouble()
                    ?: return diagnosticError("expression_error", "Value for `$k` must be numeric.")
                if (!existing.params.containsKey(k)) {
                    return diagnosticError("invalid_recipe", "Unknown parameter `$k`.")
                }
                mergedParams[k] = num
            }
        }

        for ((k, value) in mergedParams) {
            val bounds = existing.paramBounds[k] ?: continue
            val lo = bounds.first
            val hi = bounds.second
            if (lo != null && value < lo) {
                return diagnosticError("param_out_of_range", "Parameter `$k` ($value) is below minimum $lo.")
            }
            if (hi != null && value > hi) {
                return diagnosticError("param_out_of_range", "Parameter `$k` ($value) exceeds maximum $hi.")
            }
        }

        val draftId = "upd-${UUID.randomUUID().toString().substring(0, 8)}"
        val eval = try {
            backend.evaluateDraft(
                draftId = draftId,
                recipeJson = existing.recipeJson,
                paramsJson = McpJson.stringify(mergedParams),
                sectionZMm = Double.NaN,
                localPriority = true,
            )
        } catch (e: Throwable) {
            val cause = unwrapCause(e)
            return diagnosticError(cause.first, cause.second)
        }

        if (existing.conflict.hasConflicts) {
            return handleConflictPolicy(
                policy = policy,
                existing = existing,
                draft = eval,
                name = existing.name,
                filamentRoleMap = emptyMap(),
                backend = backend,
                overrides = overrides,
            )
        }

        val outcome = backend.commitDraft(eval, existing.name, existing.objectId, allowOverride = false, filamentRoleMap = emptyMap())
        val meta = McpJson.parseObject(eval.metadataJson) ?: emptyMap()
        return McpToolResult.text(
            McpJson.stringify(
                linkedMapOf<String, Any?>(
                    "status" to "updated",
                    "object_id" to outcome.objectId,
                    "revision" to outcome.revision,
                    "params" to meta["resolvedParams"],
                ),
            ),
        )
    }

    private fun handleModelInspect(
        args: Map<String, Any?>,
        backend: ParametricBackend,
        overrides: OverrideCoordinator,
    ): McpToolResult {
        val confirmationId = (args["confirmation_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        if (confirmationId != null) {
            val status = overrides.pollReadOnly(confirmationId)
                ?: return diagnosticError("confirmation_expired", "Confirmation $confirmationId was not found or expired.")
            return McpToolResult.text(
                McpJson.stringify(
                    linkedMapOf<String, Any?>(
                        "confirmation_id" to status.confirmationId,
                        "status" to status.status,
                        "object_id" to status.objectId,
                        "result_object_id" to status.resultObjectId,
                    ),
                ),
            )
        }

        val draftId = (args["draft_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val objectId = (args["object_id"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val sectionZ = (args["section_z_mm"] as? Number)?.toDouble()
        val includeRecipe = args["include_recipe"] as? Boolean ?: false

        if (draftId != null) {
            val draft = backend.getDraft(draftId)
                ?: return diagnosticError("draft_expired", "Draft $draftId is expired or unknown.")
            val eval = if (sectionZ != null && sectionZ.isFinite()) {
                try {
                    backend.evaluateDraft(draftId, draft.recipeJson, draft.paramsJson, sectionZ, localPriority = false)
                } catch (e: Throwable) {
                    val cause = unwrapCause(e)
                    return diagnosticError(cause.first, cause.second)
                }
            } else {
                draft
            }
            val meta = McpJson.parseObject(eval.metadataJson) ?: emptyMap()
            val svg = (meta["sectionSvg"] as? String)?.takeIf { it.toByteArray().size <= MAX_SVG_BYTES }
            val resp = linkedMapOf<String, Any?>(
                "kind" to "draft",
                "draft_id" to draftId,
                "params" to meta["resolvedParams"],
                "inspection" to meta["inspection"],
            )
            if (svg != null) resp["section_svg"] = svg
            if (includeRecipe) resp["recipe"] = McpJson.parseObject(eval.recipeJson)
            return McpToolResult.text(McpJson.stringify(resp))
        }

        val committed = backend.findParametricObject(objectId)
            ?: return diagnosticError("invalid_recipe", "Specify draft_id, object_id, or confirmation_id.")
        val resp = linkedMapOf<String, Any?>(
            "kind" to "committed_object",
            "object_id" to committed.objectId,
            "name" to committed.name,
            "revision" to committed.revision,
            "params" to committed.params,
            "has_conflicts" to committed.conflict.hasConflicts,
            "inspection" to committed.inspection,
        )
        if (includeRecipe) resp["recipe"] = McpJson.parseObject(committed.recipeJson)
        return McpToolResult.text(McpJson.stringify(resp))
    }

    private fun handleConflictPolicy(
        policy: String,
        existing: CommittedParametricObject,
        draft: CadEngineBridge.DraftEvaluation,
        name: String?,
        filamentRoleMap: Map<String, String>,
        backend: ParametricBackend,
        overrides: OverrideCoordinator,
    ): McpToolResult = when (policy) {
        "fork_new_object" -> {
            val outcome = backend.commitDraft(
                draft = draft,
                name = "${name ?: existing.name} (Fork)",
                targetObjectId = null,
                allowOverride = false,
                filamentRoleMap = filamentRoleMap,
            )
            McpToolResult.text(
                McpJson.stringify(
                    linkedMapOf<String, Any?>(
                        "status" to "forked",
                        "object_id" to outcome.objectId,
                        "source_object_id" to existing.objectId,
                        "revision" to outcome.revision,
                    ),
                ),
            )
        }
        "detach_parametric" -> {
            val outcome = backend.detachParametricObject(existing.objectId)
            McpToolResult.text(
                McpJson.stringify(
                    linkedMapOf<String, Any?>(
                        "status" to "detached",
                        "object_id" to outcome.objectId,
                        "revision" to outcome.revision,
                    ),
                ),
            )
        }
        "request_override" -> {
            val pending = overrides.request(
                objectId = existing.objectId,
                objectName = existing.name,
                draftId = draft.draftId,
                conflict = existing.conflict,
                expectedRevision = existing.revision,
            )
            if (pending == null) {
                diagnosticError(
                    "confirmation_busy",
                    "Another parametric override confirmation is already open; wait for the user or poll its confirmation_id.",
                )
            } else {
                McpToolResult.text(
                    McpJson.stringify(
                        linkedMapOf<String, Any?>(
                            "status" to "pending_confirmation",
                            "confirmation_id" to pending.confirmationId,
                            "object_id" to existing.objectId,
                            "expires_in_seconds" to (CONFIRMATION_TTL_MS / 1000L),
                            "painted_channels" to existing.conflict.paintedChannels,
                            "painted_triangle_count" to existing.conflict.paintedTriangleCount,
                            "modified_body_tags" to existing.conflict.modifiedBodyTags,
                        ),
                    ),
                )
            }
        }
        else -> diagnosticError(
            code = "paint_or_edit_conflict",
            message = "Object ${existing.objectId} has protected manual paint or mesh edits; choose conflict_policy=fork_new_object, detach_parametric, or request_override.",
            details = mapOf(
                "object_id" to existing.objectId,
                "painted_channels" to existing.conflict.paintedChannels,
                "painted_triangle_count" to existing.conflict.paintedTriangleCount,
                "modified_body_tags" to existing.conflict.modifiedBodyTags,
                "options" to listOf("fork_new_object", "detach_parametric", "request_override"),
            ),
        )
    }

    private fun extractParamBounds(recipeMap: Map<String, Any?>): Map<String, Pair<Double?, Double?>> {
        @Suppress("UNCHECKED_CAST")
        val params = recipeMap["params"] as? Map<String, Any?> ?: return emptyMap()
        val out = LinkedHashMap<String, Pair<Double?, Double?>>()
        for ((k, raw) in params) {
            @Suppress("UNCHECKED_CAST")
            val def = raw as? Map<String, Any?> ?: continue
            val lo = (def["min"] as? Number)?.toDouble()
            val hi = (def["max"] as? Number)?.toDouble()
            out[k] = lo to hi
        }
        return out
    }

    private fun unwrapCause(t: Throwable): Pair<String, String> {
        val root = (t as? java.util.concurrent.ExecutionException)?.cause ?: t
        if (root is CadEngineBridge.CadBridgeException) {
            val parsed = McpJson.parseObject(root.message ?: "")
            val code = (parsed?.get("code") as? String) ?: root.code
            val msg = (parsed?.get("message") as? String) ?: (root.message ?: root.code)
            return code to msg
        }
        return "invalid_recipe" to (root.message ?: "Parametric evaluation failed.")
    }

    private fun validateSupportedFormat(filename: String): McpToolResult? {
        val kind = DropIntake.kind(filename, null)
        if (kind != DropIntake.Kind.Model && kind != DropIntake.Kind.Project) {
            return diagnosticError("unsupported_format", DropIntake.refusal(filename))
        }
        return null
    }

    internal fun diagnosticError(code: String, message: String, details: Map<String, Any?> = emptyMap()): McpToolResult {
        val payload = linkedMapOf<String, Any?>(
            "error" to code,
            "message" to message,
        )
        if (details.isNotEmpty()) payload["details"] = details
        return McpToolResult.text(McpJson.stringify(payload), isError = true)
    }
}
