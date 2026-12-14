/**
 * XrParametricOverrideDialog — spatial WebXR confirmation dialog presented
 * when an MCP tool invokes `conflict_policy: "request_override"` on a
 * parametric object with manual facet paint or downstream mesh edits.
 *
 * Parity with desktop `ParametricOverrideDialog` and Android Compose
 * `ParametricOverrideDialog`: explicitly lists discarded edits and provides
 * three human actions ("Overwrite", "Fork as New Object", "Cancel").
 */
import { createXrButton, createXrSectionHeading } from './XrComponents';
import type { XrUiAdapter } from './XrUiAdapter';
import { tokens } from '../tokens';

const C = tokens.color;

export interface XrParametricOverrideContext {
  readonly confirmationId: string;
  readonly objectId: string;
  readonly objectName: string;
  readonly paintedChannels: readonly string[];
  readonly paintedTriangleCount: number;
  readonly modifiedBodyTags: readonly string[];
  readonly addedNonParametricVolumes: readonly string[];
  onOverwrite?(): void;
  onForkNewObject?(): void;
  onCancel?(): void;
}

export function renderXrParametricOverrideDialog<PanelNode, ImageNode, TextNode>(
  ui: XrUiAdapter<PanelNode, ImageNode, TextNode>,
  root: PanelNode,
  ctx: XrParametricOverrideContext,
): PanelNode {
  const container = ui.createPanel({
    width: '100%',
    height: '100%',
    flexDirection: 'column',
    fillColor: '#0d141cF5',
    cornerRadius: tokens.radius.lg,
    padding: 16,
    gap: 12,
    strokeWidth: 1,
    strokeColor: '#ffffff1a',
    overflow: 'scroll',
  });
  ui.appendChild(root, container);

  const header = ui.createPanel({
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  });
  ui.appendChild(container, header);

  ui.appendChild(
    header,
    ui.createText('Confirm Parametric Overwrite', {
      fontSize: 20,
      fontWeight: 'bold',
      color: '#ffffff',
    }),
  );

  ui.appendChild(
    container,
    ui.createText(`Updating "${ctx.objectName}" in place will discard manual edits on the baked mesh:`, {
      fontSize: 14,
      color: C.textMuted,
    }),
  );

  ui.appendChild(container, createXrSectionHeading(ui, 'Protected Edits'));

  const detailsCard = ui.createPanel({
    width: '100%',
    flexDirection: 'column',
    fillColor: '#16202b',
    cornerRadius: tokens.radius.md,
    padding: 12,
    gap: 6,
  });
  ui.appendChild(container, detailsCard);

  if (ctx.paintedChannels.length > 0) {
    ui.appendChild(
      detailsCard,
      ui.createText(`Painted channels: ${ctx.paintedChannels.join(', ')} (${ctx.paintedTriangleCount} facets)`, {
        fontSize: 13,
        color: '#ffb74d',
      }),
    );
  }
  if (ctx.modifiedBodyTags.length > 0) {
    ui.appendChild(
      detailsCard,
      ui.createText(`Modified bodies: ${ctx.modifiedBodyTags.join(', ')}`, {
        fontSize: 13,
        color: '#ffb74d',
      }),
    );
  }
  if (ctx.addedNonParametricVolumes.length > 0) {
    ui.appendChild(
      detailsCard,
      ui.createText(`Added child parts: ${ctx.addedNonParametricVolumes.join(', ')}`, {
        fontSize: 13,
        color: '#ffb74d',
      }),
    );
  }
  if (
    ctx.paintedChannels.length === 0 &&
    ctx.modifiedBodyTags.length === 0 &&
    ctx.addedNonParametricVolumes.length === 0
  ) {
    ui.appendChild(
      detailsCard,
      ui.createText('Downstream mesh or paint modifications detected.', {
        fontSize: 13,
        color: C.textMuted,
      }),
    );
  }

  ui.appendChild(
    container,
    ui.createText(
      'Choose "Fork as New Object" to preserve your painted mesh untouched and add the updated model beside it.',
      { fontSize: 13, color: C.textMuted },
    ),
  );

  const actions = ui.createPanel({
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  });
  ui.appendChild(container, actions);

  ui.appendChild(
    actions,
    createXrButton(ui, {
      label: 'Cancel',
      onClick: () => ctx.onCancel?.(),
    }).root,
  );

  ui.appendChild(
    actions,
    createXrButton(ui, {
      label: 'Fork as New Object',
      primary: true,
      onClick: () => ctx.onForkNewObject?.(),
    }).root,
  );

  ui.appendChild(
    actions,
    createXrButton(ui, {
      label: 'Overwrite',
      danger: true,
      onClick: () => ctx.onOverwrite?.(),
    }).root,
  );

  return container;
}
