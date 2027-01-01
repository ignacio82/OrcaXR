/**
 * WebXR 1:1 true-metric tabletop Live 3D Print Twin mount.
 *
 * Positions the shared `LiveTwinSurface.group` at true 1:1 physical metric scale
 * (`scale = 1.0`, positioned 0.68 m in front and 0.22 m below eye level, honoring
 * `XrLayout.ts` non-overlap clearances) and supports 6DoF two-step tap-to-exclude.
 */
import * as THREE from 'three';
import type { LiveTwinController, LiveTwinPieceStatus } from '../preview/LiveTwinController';

export interface XrLiveTwinTabletopPose {
  readonly enabled: boolean;
  readonly scale: number;
  readonly position: readonly [number, number, number];
}

export const XR_LIVE_TWIN_DEFAULT_POSE: XrLiveTwinTabletopPose = Object.freeze({
  enabled: false,
  scale: 1.0,
  position: [0, -0.22, -0.68] as const,
});

export class XrLiveTwin {
  private tabletopEnabled = false;
  private readonly savedPosition = new THREE.Vector3();
  private readonly savedScale = new THREE.Vector3(1, 1, 1);

  constructor(private readonly controller: LiveTwinController) {}

  isTabletopEnabled(): boolean {
    return this.tabletopEnabled;
  }

  /** Toggles true 1:1 metric tabletop placement in WebXR without overlapping `XrLayout` cards. */
  setTabletopMode(enabled: boolean): void {
    if (this.tabletopEnabled === enabled) return;
    const group = this.controller.surface.group;
    if (enabled) {
      this.savedPosition.copy(group.position);
      this.savedScale.copy(group.scale);
      group.position.set(
        XR_LIVE_TWIN_DEFAULT_POSE.position[0],
        XR_LIVE_TWIN_DEFAULT_POSE.position[1],
        XR_LIVE_TWIN_DEFAULT_POSE.position[2],
      );
      group.scale.setScalar(XR_LIVE_TWIN_DEFAULT_POSE.scale);
    } else {
      group.position.copy(this.savedPosition);
      group.scale.copy(this.savedScale);
    }
    group.updateMatrixWorld(true);
    this.tabletopEnabled = enabled;
  }

  /** Step 1 of 6DoF two-step tap-to-exclude: raycasts controller pointer into printer-mm prisms. */
  async pickFromXrController(ray: THREE.Ray): Promise<LiveTwinPieceStatus | null> {
    return this.controller.pickRay(ray);
  }
}
