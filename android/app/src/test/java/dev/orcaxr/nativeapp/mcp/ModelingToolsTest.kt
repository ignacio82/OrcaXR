package dev.orcaxr.nativeapp.mcp

import dev.orcaxr.nativeapp.mcp.tools.ModelingTools
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.Base64

class ModelingToolsTest {

    private class FakeImportBackend : ModelingTools.ImportBackend {
        val uploads = mutableMapOf<String, McpServer.StagedUpload>()
        var lastFilename: String? = null
        var nextResult: ModelingTools.ImportExecutionResult = ModelingTools.ImportExecutionResult(
            objectIds = listOf("obj-1"),
            classification = ModelingTools.CLASSIFICATION_STATIC_MESH,
            editableParams = false,
            maxDimensionMm = 40.0,
            minDimensionMm = 2.0,
            bedWidthMm = 250.0,
            bedDepthMm = 250.0,
            bedHeightMm = 250.0,
            printability = mapOf("ready_to_slice" to true, "thin_feature_count" to 0),
        )

        override fun consumeUpload(handle: String): McpServer.StagedUpload? = uploads.remove(handle)

        override suspend fun importFromFile(
            file: File,
            filename: String,
            targetPlateId: String?,
        ): ModelingTools.ImportExecutionResult {
            assertTrue("Staged upload file should exist during import", file.isFile)
            lastFilename = filename
            return nextResult
        }

        override suspend fun importFromBytes(
            bytes: ByteArray,
            filename: String,
            targetPlateId: String?,
        ): ModelingTools.ImportExecutionResult {
            lastFilename = filename
            return nextResult
        }

        override suspend fun importFromContentUri(
            uriString: String,
            filenameOverride: String?,
            targetPlateId: String?,
        ): ModelingTools.ImportExecutionResult {
            lastFilename = filenameOverride ?: uriString.substringAfterLast('/')
            return nextResult
        }
    }

    private fun parseTextJson(result: McpToolResult): Map<String, Any?> {
        val text = (result.content.first() as McpContent.Text).text
        return McpJson.parseObject(text) ?: error("Expected JSON text, got: $text")
    }

    @Test
    fun rejectsRawHostPathsAndOversizedInlinePayloads() = runBlocking {
        val registry = McpToolRegistry()
        val backend = FakeImportBackend()
        ModelingTools.registerWithBackend(registry, backend)

        // Raw filesystem path rejected
        val rawPath = registry.callTool("model_import", mapOf("uri" to "/sdcard/Download/part.stl"))!!
        assertTrue(rawPath.isError)
        assertEquals("raw_host_path_forbidden", parseTextJson(rawPath)["error"])

        // file:// URI rejected
        val fileUri = registry.callTool("model_import", mapOf("uri" to "file:///data/local/tmp/part.step"))!!
        assertTrue(fileUri.isError)
        assertEquals("raw_host_path_forbidden", parseTextJson(fileUri)["error"])

        // Path traversal in filename rejected
        val traversal = registry.callTool(
            "model_import",
            mapOf("data_base64" to Base64.getEncoder().encodeToString("solid x".toByteArray()), "filename" to "../evil.stl"),
        )!!
        assertTrue(traversal.isError)
        assertEquals("raw_host_path_forbidden", parseTextJson(traversal)["error"])

        // Oversized inline base64 (> 4 MiB) rejected
        val oversizedB64 = "A".repeat(5_600_000)
        val tooLarge = registry.callTool(
            "model_import",
            mapOf("data_base64" to oversizedB64, "filename" to "huge.stl"),
        )!!
        assertTrue(tooLarge.isError)
        assertEquals("payload_too_large", parseTextJson(tooLarge)["error"])
    }

    @Test
    fun consumesUploadHandleClassifiesStepAndDeletesTempFile() = runBlocking {
        val registry = McpToolRegistry()
        val backend = FakeImportBackend()
        backend.nextResult = ModelingTools.ImportExecutionResult(
            objectIds = listOf("obj-step-1"),
            classification = ModelingTools.CLASSIFICATION_BREP_BAKED,
            editableParams = false,
            maxDimensionMm = 60.0,
            minDimensionMm = 3.0,
            bedWidthMm = 270.0,
            bedDepthMm = 270.0,
            bedHeightMm = 270.0,
            printability = mapOf("ready_to_slice" to true, "thin_feature_count" to 0),
        )
        val tempFile = Files.createTempFile("mcp-step-", ".bin").toFile()
        tempFile.writeText("ISO-10303-21;\nEND-ISO-10303-21;\n")
        backend.uploads["handle-123"] = McpServer.StagedUpload(
            handle = "handle-123",
            file = tempFile,
            filename = "bracket.step",
            sizeBytes = tempFile.length(),
            createdAtMs = 0L,
        )
        ModelingTools.registerWithBackend(registry, backend)

        val result = registry.callTool("model_import", mapOf("upload_handle" to "handle-123"))!!
        assertFalse(result.isError)
        val payload = parseTextJson(result)
        assertEquals("imported", payload["status"])
        assertEquals("obj-step-1", payload["object_id"])
        assertEquals("imported_brep_baked", payload["classification"])
        assertEquals(false, payload["editable_params"])
        assertNotNull(payload["printability"])
        assertFalse("Temp upload file must be deleted after import", tempFile.exists())

        // Reusing the same handle must fail
        val replay = registry.callTool("model_import", mapOf("upload_handle" to "handle-123"))!!
        assertTrue(replay.isError)
        assertEquals("invalid_upload_handle", parseTextJson(replay)["error"])
    }

    @Test
    fun emitsUnitRangeAndBedOverflowWarningsForUnitlessStlAndObj() = runBlocking {
        val registry = McpToolRegistry()
        val backend = FakeImportBackend()
        ModelingTools.registerWithBackend(registry, backend)

        // Sub-1mm unitless STL triggers meter/inch scale warning
        backend.nextResult = ModelingTools.ImportExecutionResult(
            objectIds = listOf("obj-tiny"),
            classification = ModelingTools.CLASSIFICATION_STATIC_MESH,
            editableParams = false,
            maxDimensionMm = 0.08,
            minDimensionMm = 0.02,
            bedWidthMm = 250.0,
            bedDepthMm = 250.0,
            bedHeightMm = 250.0,
            printability = mapOf("ready_to_slice" to false, "thin_feature_count" to 12),
        )
        val tinyB64 = Base64.getEncoder().encodeToString("solid tiny\nendsolid tiny\n".toByteArray())
        val tinyRes = registry.callTool("model_import", mapOf("data_base64" to tinyB64, "filename" to "tiny.stl"))!!
        assertFalse(tinyRes.isError)
        @Suppress("UNCHECKED_CAST")
        val tinyWarnings = parseTextJson(tinyRes)["warnings"] as List<String>
        assertTrue("Expected < 1 mm unit warning, got $tinyWarnings", tinyWarnings.any { it.contains("smaller than 1 mm") })

        // Bed-overflowing OBJ triggers bed overflow warning
        backend.nextResult = ModelingTools.ImportExecutionResult(
            objectIds = listOf("obj-huge"),
            classification = ModelingTools.CLASSIFICATION_STATIC_MESH,
            editableParams = false,
            maxDimensionMm = 420.0,
            minDimensionMm = 2.0,
            bedWidthMm = 250.0,
            bedDepthMm = 250.0,
            bedHeightMm = 250.0,
            printability = mapOf("ready_to_slice" to false),
        )
        val hugeRes = registry.callTool("model_import", mapOf("data_base64" to tinyB64, "filename" to "huge.obj"))!!
        assertFalse(hugeRes.isError)
        @Suppress("UNCHECKED_CAST")
        val hugeWarnings = parseTextJson(hugeRes)["warnings"] as List<String>
        assertTrue("Expected bed overflow warning, got $hugeWarnings", hugeWarnings.any { it.contains("exceeds build volume") })
    }

    private class FakeParametricBackend(
        var enabled: Boolean = true,
        var revision: Long = 10L,
    ) : ModelingTools.ParametricBackend {
        val drafts = LinkedHashMap<String, dev.orcaxr.core.CadEngineBridge.DraftEvaluation>()
        val objects = LinkedHashMap<String, ModelingTools.CommittedParametricObject>()
        var nextSvg: String? = "<svg viewBox=\"0 0 10 10\"><path d=\"M0 0L10 10\"/></svg>"

        override fun isParametricEnabled(): Boolean = enabled
        override fun currentRevision(): Long = revision

        override fun evaluateDraft(
            draftId: String,
            recipeJson: String,
            paramsJson: String,
            sectionZMm: Double,
            localPriority: Boolean,
        ): dev.orcaxr.core.CadEngineBridge.DraftEvaluation {
            val recipe = McpJson.parseObject(recipeJson) ?: emptyMap()
            val overrides = McpJson.parseObject(paramsJson) ?: emptyMap()
            val resolved = linkedMapOf<String, Double>()
            @Suppress("UNCHECKED_CAST")
            val defs = recipe["params"] as? Map<String, Any?> ?: emptyMap()
            for ((k, raw) in defs) {
                @Suppress("UNCHECKED_CAST")
                val def = raw as? Map<String, Any?> ?: continue
                val d = (def["default"] as? Number)?.toDouble() ?: 0.0
                resolved[k] = (overrides[k] as? Number)?.toDouble() ?: d
            }
            val meta = linkedMapOf<String, Any?>(
                "recipeHash" to "hash-$draftId",
                "resolvedParams" to resolved,
                "inspection" to mapOf(
                    "sizeMm" to listOf(resolved["width"] ?: 40.0, 30.0, 20.0),
                    "totalTriangles" to 12,
                ),
            )
            if (!sectionZMm.isNaN() && nextSvg != null) {
                meta["sectionSvg"] = nextSvg
            }
            val eval = dev.orcaxr.core.CadEngineBridge.DraftEvaluation(
                draftId = draftId,
                recipeJson = recipeJson,
                paramsJson = paramsJson,
                metadataJson = McpJson.stringify(meta),
                bodies = emptyList(),
                totalBytes = 128,
            )
            drafts[draftId] = eval
            return eval
        }

        override fun getDraft(draftId: String) = drafts[draftId]

        override fun findParametricObject(objectId: String?): ModelingTools.CommittedParametricObject? {
            if (!objectId.isNullOrBlank()) return objects[objectId]
            return if (objects.size == 1) objects.values.first() else null
        }

        override fun listParametricObjects() = objects.values.toList()

        override fun commitDraft(
            draft: dev.orcaxr.core.CadEngineBridge.DraftEvaluation,
            name: String?,
            targetObjectId: String?,
            allowOverride: Boolean,
            filamentRoleMap: Map<String, String>,
        ): ModelingTools.CommitDraftOutcome {
            val id = targetObjectId ?: "obj-${objects.size + 1}"
            val meta = McpJson.parseObject(draft.metadataJson) ?: emptyMap()
            val recipe = McpJson.parseObject(draft.recipeJson) ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val resolved = (meta["resolvedParams"] as? Map<String, Any?>)?.mapValues { (_, v) ->
                (v as? Number)?.toDouble() ?: 0.0
            } ?: emptyMap()
            val bounds = linkedMapOf<String, Pair<Double?, Double?>>()
            @Suppress("UNCHECKED_CAST")
            val defs = recipe["params"] as? Map<String, Any?> ?: emptyMap()
            for ((k, raw) in defs) {
                @Suppress("UNCHECKED_CAST")
                val def = raw as? Map<String, Any?> ?: continue
                bounds[k] = ((def["min"] as? Number)?.toDouble()) to ((def["max"] as? Number)?.toDouble())
            }
            revision += 1L
            objects[id] = ModelingTools.CommittedParametricObject(
                objectId = id,
                name = name ?: "Bracket",
                revision = revision,
                recipeJson = draft.recipeJson,
                params = resolved,
                paramBounds = bounds,
                conflict = ModelingTools.ParametricConflictInfo(hasConflicts = false),
            )
            return ModelingTools.CommitDraftOutcome(objectId = id, revision = revision, forked = targetObjectId == null)
        }

        override fun detachParametricObject(objectId: String): ModelingTools.CommitDraftOutcome {
            objects.remove(objectId)
            revision += 1L
            return ModelingTools.CommitDraftOutcome(objectId = objectId, revision = revision, detached = true)
        }

        override fun auditDraftPrintability(
            draft: dev.orcaxr.core.CadEngineBridge.DraftEvaluation,
            targetPlateId: String?,
        ): Map<String, Any?> = mapOf("fits_build_volume" to true)
    }

    private fun sampleRecipe(): Map<String, Any?> = mapOf(
        "schemaVersion" to 1,
        "name" to "Sensor Bracket",
        "params" to mapOf(
            "width" to mapOf("default" to 40.0, "min" to 10.0, "max" to 120.0),
            "wall" to mapOf("default" to 2.5, "min" to 1.0, "max" to 10.0),
        ),
        "nodes" to listOf(mapOf("id" to "base", "op" to "box", "size" to listOf("width", 30.0, 20.0))),
        "outputs" to listOf(mapOf("bodyTag" to "body", "node" to "base")),
    )

    @Test
    fun fiveToolParametricLifecycleAndOverrideCoordinatorRules() = runBlocking {
        var nowMs = 1_000L
        val uiSnapshots = mutableListOf<ModelingTools.PendingOverrideConfirmation?>()
        val coordinator = ModelingTools.OverrideCoordinator(
            clockMs = { nowMs },
            ttlMs = 60_000L,
            onUiChange = { uiSnapshots.add(it) },
        )
        val registry = McpToolRegistry()
        val parametric = FakeParametricBackend()
        ModelingTools.registerWithBackends(registry, FakeImportBackend(), parametric, coordinator)

        // 1. model_draft -> model_inspect (with SVG <= 64 KiB) -> model_commit
        val drafted = registry.callTool("model_draft", mapOf("recipe" to sampleRecipe()))!!
        assertFalse(drafted.isError)
        val draftId = parseTextJson(drafted)["draft_id"] as String

        val inspected = registry.callTool("model_inspect", mapOf("draft_id" to draftId, "section_z_mm" to 5.0))!!
        assertFalse(inspected.isError)
        assertTrue((parseTextJson(inspected)["section_svg"] as String).startsWith("<svg"))

        // Oversized SVG (> 64 KiB) is omitted cleanly
        parametric.nextSvg = "<svg>" + "x".repeat(ModelingTools.MAX_SVG_BYTES + 128) + "</svg>"
        val inspectedHugeSvg = registry.callTool("model_inspect", mapOf("draft_id" to draftId, "section_z_mm" to 5.0))!!
        assertFalse(inspectedHugeSvg.isError)
        assertEquals(null, parseTextJson(inspectedHugeSvg)["section_svg"])

        // Stale base_revision rejected
        val staleCommit = registry.callTool("model_commit", mapOf("draft_id" to draftId, "base_revision" to 999))!!
        assertTrue(staleCommit.isError)
        assertEquals("base_revision_mismatch", parseTextJson(staleCommit)["error"])

        val committed = registry.callTool("model_commit", mapOf("draft_id" to draftId, "base_revision" to 10))!!
        assertFalse(committed.isError)
        val objectId = parseTextJson(committed)["object_id"] as String

        // 2. model_update_params: out-of-range rejected, valid delta succeeds
        val badRange = registry.callTool("model_update_params", mapOf("object_id" to objectId, "params" to mapOf("width" to 500.0)))!!
        assertTrue(badRange.isError)
        assertEquals("param_out_of_range", parseTextJson(badRange)["error"])

        val updated = registry.callTool("model_update_params", mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 1.5)))!!
        assertFalse(updated.isError)
        @Suppress("UNCHECKED_CAST")
        assertEquals(4.0, (parseTextJson(updated)["params"] as Map<String, Any?>)["wall"])

        // 3. Conflict protection: refuse -> fork_new_object -> request_override (max-1 + TTL + staleness)
        val current = parametric.objects[objectId]!!
        parametric.objects[objectId] = current.copy(
            conflict = ModelingTools.ParametricConflictInfo(
                hasConflicts = true,
                paintedChannels = listOf("color"),
                paintedTriangleCount = 14,
                paintHash = "paint-v1",
            ),
        )
        val refused = registry.callTool("model_update_params", mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5)))!!
        assertTrue(refused.isError)
        assertEquals("paint_or_edit_conflict", parseTextJson(refused)["error"])

        val forked = registry.callTool(
            "model_update_params",
            mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5), "conflict_policy" to "fork_new_object"),
        )!!
        assertFalse(forked.isError)
        assertEquals("forked", parseTextJson(forked)["status"])

        // request_override opens confirmation modal; 2nd concurrent request gets confirmation_busy
        val req1 = registry.callTool(
            "model_update_params",
            mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5), "conflict_policy" to "request_override"),
        )!!
        assertFalse(req1.isError)
        val confId = parseTextJson(req1)["confirmation_id"] as String
        assertEquals("pending_confirmation", parseTextJson(req1)["status"])
        assertNotNull(uiSnapshots.last())

        val req2 = registry.callTool(
            "model_update_params",
            mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5), "conflict_policy" to "request_override"),
        )!!
        assertTrue(req2.isError)
        assertEquals("confirmation_busy", parseTextJson(req2)["error"])

        // Read-only polling reports pending, then stale if paintHash drifts on human tap
        val pollPending = registry.callTool("model_inspect", mapOf("confirmation_id" to confId))!!
        assertEquals("pending", parseTextJson(pollPending)["status"])

        val resolvedStale = coordinator.resolveFromHumanUi(
            confirmationId = confId,
            decision = ModelingTools.OverrideDecision.OVERWRITE,
            currentRevision = parametric.objects[objectId]!!.revision,
            currentPaintHash = "paint-v2-drifted",
        ) { _, _ -> objectId }
        assertEquals("stale", resolvedStale?.status)

        val pollStale = registry.callTool("model_inspect", mapOf("confirmation_id" to confId))!!
        assertEquals("stale", parseTextJson(pollStale)["status"])

        // TTL expiry after 60 s
        val req3 = registry.callTool(
            "model_update_params",
            mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5), "conflict_policy" to "request_override"),
        )!!
        val confId3 = parseTextJson(req3)["confirmation_id"] as String
        nowMs += 61_000L
        val pollExpired = registry.callTool("model_inspect", mapOf("confirmation_id" to confId3))!!
        assertEquals("expired", parseTextJson(pollExpired)["status"])

        // detach_parametric removes parametric binding cleanly
        val detached = registry.callTool(
            "model_update_params",
            mapOf("object_id" to objectId, "deltas" to mapOf("wall" to 0.5), "conflict_policy" to "detach_parametric"),
        )!!
        assertFalse(detached.isError)
        assertEquals("detached", parseTextJson(detached)["status"])

        // parametric_disabled when turned off in settings
        parametric.enabled = false
        val disabled = registry.callTool("model_draft", mapOf("recipe" to sampleRecipe()))!!
        assertTrue(disabled.isError)
        assertEquals("parametric_disabled", parseTextJson(disabled)["error"])
    }

    @Test
    fun aiParametricSummaryIsBoundedAndIndexedMeshPayloadHasCanonicalDigest() {
        val manyParams = (1..80).associate { "long_parameter_name_$it" to (it * 1.5) }
        val manyBounds = manyParams.keys.associateWith { 0.0 as Double? to 200.0 as Double? }
        val summary = ModelingTools.formatParametricSummaryForAi(
            ModelingTools.CommittedParametricObject(
                objectId = "obj-1",
                name = "Complex Enclosure",
                revision = 1L,
                recipeJson = "{}",
                params = manyParams,
                paramBounds = manyBounds,
                conflict = ModelingTools.ParametricConflictInfo(false),
            ),
        )
        assertTrue("Summary must be <= 800 chars, got ${summary.length}", summary.length <= 800)
        assertTrue(summary.startsWith("PARAMETRIC OBJECT: id=obj-1"))

        val encoded = ModelingTools.encodeIndexedMeshPayload(
            assetId = "324e21ba-312f-42c8-a131-6cd33a2da2a3",
            positions = floatArrayOf(0f, 0f, 0f, 10f, 0f, 0f, 0f, 10f, 0f),
            indices = intArrayOf(0, 1, 2),
        )
        assertTrue(encoded.digest.startsWith("fnv1a64:"))
        assertEquals(24, encoded.digest.length)
    }
}
