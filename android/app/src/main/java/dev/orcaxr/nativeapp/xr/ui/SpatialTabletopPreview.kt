package dev.orcaxr.nativeapp.xr.ui

import android.util.Log
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.xr.runtime.Session
import androidx.xr.runtime.math.BoundingBox
import androidx.xr.runtime.math.Pose
import androidx.xr.runtime.math.Quaternion
import androidx.xr.runtime.math.Vector3
import androidx.xr.scenecore.AlphaMode
import androidx.xr.scenecore.ByteBufferRegion
import androidx.xr.scenecore.CustomMesh
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.KhronosUnlitMaterial
import androidx.xr.scenecore.MeshBuffer
import androidx.xr.scenecore.MeshEntity
import androidx.xr.scenecore.MeshSubsetTopology
import androidx.xr.scenecore.VertexAttribute
import androidx.xr.scenecore.VertexAttributeType
import androidx.xr.scenecore.VertexLayout
import androidx.xr.scenecore.scene
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.xr.LocalXrAdapter
import dev.orcaxr.nativeapp.xr.XrCapabilityAdapter
import dev.orcaxr.renderer.MeshChunk
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer
import java.util.Locale

/** Fixed spatial dimensions for the 1:1 Tabletop Preview control badge. */
object SpatialTabletopLayout {
    val BadgeWidth = 360.dp
    val BadgeHeight = 96.dp
    const val TRUE_METRIC_SCALE = 1.0f
    const val DEFAULT_DISTANCE_Z_M = -0.68f
    const val DEFAULT_HEIGHT_Y_M = -0.22f
    const val YAW_STEP_DEGREES = 30f
}

private class TabletopSceneBatch(
    val root: Entity,
    val material: KhronosUnlitMaterial,
    val buffers: List<MeshBuffer>,
    val meshes: List<CustomMesh>,
    val entities: List<MeshEntity>,
) {
    /**
     * SceneCore rc01 Impress safety rule:
     * `imp::Mesh` `OwnedPtr` aborts in `owned_ptr.h` if `CustomMesh.close()` or `MeshBuffer.close()`
     * is called while any `MeshEntity` still holds a borrow. Detach and hide entities immediately,
     * then retain this batch in [XrCapabilityAdapter.retainTombstonedSceneResource] until session teardown.
     */
    fun tombstone(adapter: XrCapabilityAdapter?) {
        runCatching {
            entities.forEach { entity ->
                entity.setEnabled(false)
                entity.parent = null
            }
            root.setEnabled(false)
            root.parent = null
        }
        adapter?.retainTombstonedSceneResource(this)
    }
}

private sealed interface TabletopState {
    data object Loading : TabletopState
    data object Unavailable : TabletopState
    data class Ready(
        val bedWidthMm: Double,
        val bedDepthMm: Double,
        val bedHeightMm: Double,
        val totalTriangles: Int,
        val decimated: Boolean,
    ) : TabletopState
    data class Error(val detail: String) : TabletopState
}

/**
 * True 1:1 physical-scale Android XR Tabletop Preview controller and compact 360×96 dp control badge.
 *
 * Mounts the active build plate's decimated geometry and 0.8 mm build-volume wireframe cage directly
 * into `session.scene.activitySpace` at `1.0f` metric scale (`1000 mm = 1.0 m`), using `:renderer-api`
 * [dev.orcaxr.renderer.MeshPacking] chunks and SceneCore rc01 tombstone teardown.
 */
@Composable
fun SpatialTabletopPreview(
    model: ProjectModel,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    liveTwinActive: Boolean = false,
) {
    val xrAdapter = LocalXrAdapter.current
    val session = xrAdapter?.scenecoreSession
    var yawDegrees by remember { mutableFloatStateOf(0f) }
    var state by remember { mutableStateOf<TabletopState>(TabletopState.Loading) }
    val activeBatch = remember { arrayOfNulls<TabletopSceneBatch>(1) }

    val revision = model.view.revision
    val plateId = model.view.activePlate?.id

    DisposableEffect(xrAdapter) {
        onDispose {
            activeBatch[0]?.tombstone(xrAdapter)
            activeBatch[0] = null
        }
    }

    LaunchedEffect(session, revision, plateId) {
        if (session == null) {
            state = TabletopState.Unavailable
            return@LaunchedEffect
        }
        state = TabletopState.Loading
        try {
            val snapshot = withContext(Dispatchers.IO) {
                model.workspace.activePlateTabletopSnapshot(TabletopMeshBuilder.MODEL_TRIANGLE_BUDGET).get()
            }
            val built = withContext(Dispatchers.Default) {
                TabletopMeshBuilder.build(snapshot)
            }
            val nextBatch = uploadTabletopBatch(session, built.chunks, yawDegrees)
            activeBatch[0]?.tombstone(xrAdapter)
            activeBatch[0] = nextBatch
            state = TabletopState.Ready(
                bedWidthMm = built.bedWidthMm,
                bedDepthMm = built.bedDepthMm,
                bedHeightMm = built.bedHeightMm,
                totalTriangles = built.totalTriangles,
                decimated = built.decimated,
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Throwable) {
            Log.e("OrcaXR:Tabletop", "Failed to build 1:1 tabletop preview", failure)
            state = TabletopState.Error(failure.message ?: failure.javaClass.simpleName)
        }
    }

    LaunchedEffect(yawDegrees) {
        activeBatch[0]?.let { batch ->
            runCatching {
                batch.root.setPose(tabletopPose(yawDegrees))
                batch.root.setScale(SpatialTabletopLayout.TRUE_METRIC_SCALE)
            }
        }
    }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .spatialPanel(strong = true),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent),
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = stringResource(R.string.xr_tabletop_title),
                    style = MaterialTheme.typography.titleSmall,
                    color = XrSpatialTokens.ColorMintBright,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { heading() },
                )
                val subtitle = if (liveTwinActive) {
                    stringResource(R.string.live_twin_tabletop_redirect)
                } else when (val current = state) {
                    TabletopState.Loading -> stringResource(R.string.xr_tabletop_loading)
                    TabletopState.Unavailable -> stringResource(R.string.xr_tabletop_unavailable)
                    is TabletopState.Error -> current.detail
                    is TabletopState.Ready -> stringResource(
                        R.string.xr_tabletop_metrics,
                        String.format(Locale.US, "%.0f", current.bedWidthMm),
                        String.format(Locale.US, "%.0f", current.bedDepthMm),
                        String.format(Locale.US, "%.0f", current.bedHeightMm),
                        current.totalTriangles,
                    )
                }
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = XrSpatialTokens.ColorTextMuted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                IconButton(
                    onClick = { yawDegrees = (yawDegrees - SpatialTabletopLayout.YAW_STEP_DEGREES + 360f) % 360f },
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_undo),
                        contentDescription = stringResource(R.string.xr_tabletop_rotate_left),
                        tint = XrSpatialTokens.ColorText,
                    )
                }
                IconButton(
                    onClick = { yawDegrees = (yawDegrees + SpatialTabletopLayout.YAW_STEP_DEGREES) % 360f },
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_redo),
                        contentDescription = stringResource(R.string.xr_tabletop_rotate_right),
                        tint = XrSpatialTokens.ColorText,
                    )
                }
                IconButton(
                    onClick = onClose,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_disabled_by_default),
                        contentDescription = stringResource(R.string.xr_tabletop_close),
                        tint = XrSpatialTokens.ColorMint,
                    )
                }
            }
        }
    }
}

private fun tabletopPose(yawDegrees: Float): Pose = Pose(
    Vector3(0f, SpatialTabletopLayout.DEFAULT_HEIGHT_Y_M, SpatialTabletopLayout.DEFAULT_DISTANCE_Z_M),
    Quaternion.fromAxisAngle(Vector3(0f, 1f, 0f), yawDegrees),
)

private fun vertexLayout(): VertexLayout = VertexLayout.Builder()
    .addAttribute(VertexAttribute.POSITION, VertexAttributeType.FLOAT3)
    .startNextBuffer()
    .addAttribute(VertexAttribute.COLOR, VertexAttributeType.UBYTE4_NORM)
    .build()

private fun region(buffer: ByteBuffer): ByteBufferRegion =
    ByteBufferRegion(buffer, buffer.position(), buffer.remaining())

private suspend fun uploadTabletopBatch(
    session: Session,
    chunks: List<MeshChunk>,
    yawDegrees: Float,
): TabletopSceneBatch {
    val material = KhronosUnlitMaterial.create(session, AlphaMode.OPAQUE)
    val root = Entity.create(
        session = session,
        name = "OrcaXRTabletopPreview",
        pose = tabletopPose(yawDegrees),
        parent = session.scene.activitySpace,
    )
    root.setScale(SpatialTabletopLayout.TRUE_METRIC_SCALE)

    val layout = vertexLayout()
    val buffers = ArrayList<MeshBuffer>(chunks.size)
    val meshes = ArrayList<CustomMesh>(chunks.size)
    val entities = ArrayList<MeshEntity>(chunks.size)

    try {
        for (chunk in chunks) {
            var buffer: MeshBuffer? = null
            var mesh: CustomMesh? = null
            var entity: MeshEntity? = null
            try {
                buffer = MeshBuffer.create(
                    session,
                    layout,
                    listOf(region(chunk.positions), region(chunk.colors)),
                    region(chunk.indices),
                )
                val minCorner = Vector3(
                    chunk.center[0] - chunk.halfExtent[0],
                    chunk.center[1] - chunk.halfExtent[1],
                    chunk.center[2] - chunk.halfExtent[2],
                )
                val maxCorner = Vector3(
                    chunk.center[0] + chunk.halfExtent[0],
                    chunk.center[1] + chunk.halfExtent[1],
                    chunk.center[2] + chunk.halfExtent[2],
                )
                mesh = CustomMesh.BuilderFromMeshBuffer(session, buffer)
                    .addSubset(MeshSubsetTopology.TRIANGLES, 0, chunk.facetCount * 3)
                    .setBounds(BoundingBox.fromMinMax(minCorner, maxCorner))
                    .build()
                entity = MeshEntity.create(session, mesh, listOf(material))
                entity.setScale(SpatialTabletopLayout.TRUE_METRIC_SCALE)
                entity.parent = root
                buffers += buffer
                meshes += mesh
                entities += entity
            } catch (failure: Exception) {
                if (entity == null) {
                    runCatching { mesh?.close() }
                    runCatching { buffer?.close() }
                } else {
                    entity.setEnabled(false)
                    entity.parent = null
                }
                throw failure
            }
        }
        return TabletopSceneBatch(root, material, buffers, meshes, entities)
    } catch (failure: Exception) {
        entities.forEach {
            runCatching {
                it.setEnabled(false)
                it.parent = null
            }
        }
        runCatching {
            root.setEnabled(false)
            root.parent = null
        }
        if (entities.isEmpty()) {
            runCatching { material.close() }
        }
        throw failure
    }
}
