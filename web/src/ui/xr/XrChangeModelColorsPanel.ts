/**
 * XrChangeModelColorsPanel — pure XrUiAdapter paged inspector panel for Change Model Colors.
 *
 * Uses explicit Prev / Next paging (3 rows per page, zero scroll containers, >= 58 px/mm hit targets)
 * and renders inside XrLayout's existing `inspector` surface without introducing any bespoke UICard.
 */
import { t } from '../../l10n/t';
import type { FilamentId } from '../../project/domain/ids';
import {
  describeUsageCounts,
  type ChangeModelColorsScopeMode,
  type ChangeModelColorsState,
} from '../../workspace/ChangeModelColorsController';
import { tokens } from '../tokens';
import { XR_HIT, XR_TYPE, createXrColumn, createXrRow, createXrTextButton } from './XrChrome';
import type { XrUiAdapter } from './XrUiAdapter';

const C = tokens.color;
const ROWS_PER_PAGE = 3;
const OPTIONS_PER_PAGE = 6;
const XR_MIN_TARGET = Math.max(XR_HIT.row, 58);

export interface XrChangeModelColorsPanelContext {
  readonly state: ChangeModelColorsState;
  readonly page: number;
  readonly expandedSourceKey: string | null;
  readonly optionPage: number;
  onSetPage(page: number): void;
  onExpandRow(sourceKey: string | null): void;
  onSetOptionPage(page: number): void;
  onSetScope(mode: ChangeModelColorsScopeMode): void;
  onUpdateSelection(): void;
  onReload(): void;
  onSelectDestination(source: FilamentId | null, destination: FilamentId): void;
  onSwap(): void;
  onAutoMatch(): void;
  onReset(): void;
  onApply(): void;
  onCancel(): void;
}

export interface XrChangeModelColorsRender<PanelNode> {
  readonly root: PanelNode;
  readonly pageCount: number;
  readonly visibleRowKeys: readonly string[];
}

export function renderXrChangeModelColorsPanel<PanelNode, ImageNode, TextNode>(
  ui: XrUiAdapter<PanelNode, ImageNode, TextNode>,
  root: PanelNode,
  ctx: XrChangeModelColorsPanelContext,
): XrChangeModelColorsRender<PanelNode> {
  const { state } = ctx;
  const body = createXrColumn(ui, { gap: tokens.space.sm });
  ui.appendChild(root, body);

  // Live preview pill
  if (state.activeChangeCount > 0 && !state.stale) {
    const pill = ui.createPanel({
      fillColor: C.accentSoft,
      cornerRadius: tokens.radius.sm,
      paddingLeft: tokens.space.md,
      paddingRight: tokens.space.md,
      paddingTop: tokens.space.xs,
      paddingBottom: tokens.space.xs,
    });
    ui.appendChild(
      pill,
      ui.createText(t('ui.changeModelColors.previewing', 'Previewing unsaved changes'), {
        fontSize: XR_TYPE.dense,
        color: C.accent,
      }),
    );
    ui.appendChild(body, pill);
  }

  // Scope bar
  const scopeRow = createXrRow(ui, { gap: tokens.space.xs });
  const scopes: readonly { id: ChangeModelColorsScopeMode; label: string; enabled: boolean }[] = [
    {
      id: 'selected',
      label: t('ui.changeModelColors.scopeSelected', 'Selected'),
      enabled: state.pinnedObjectIds.length > 0 || state.selectionDrifted,
    },
    { id: 'activePlate', label: t('ui.changeModelColors.scopeActivePlate', 'Active Plate'), enabled: true },
    { id: 'project', label: t('ui.changeModelColors.scopeProject', 'Entire Project'), enabled: true },
  ];
  for (const s of scopes) {
    const btn = createXrTextButton(ui, {
      label: s.label,
      height: XR_MIN_TARGET,
      flexGrow: 1,
      selected: state.scopeMode === s.id,
      enabled: s.enabled && !state.applying,
      fontSize: XR_TYPE.dense,
      onClick: () => ctx.onSetScope(s.id),
    });
    ui.appendChild(scopeRow, btn.root);
  }
  ui.appendChild(body, scopeRow);

  // Selection drift chip
  if (state.selectionDrifted) {
    const driftBtn = createXrTextButton(ui, {
      label: t('ui.changeModelColors.updateSelection', 'Update to current selection'),
      height: XR_MIN_TARGET,
      fontSize: XR_TYPE.dense,
      enabled: !state.applying,
      onClick: () => ctx.onUpdateSelection(),
    });
    ui.appendChild(body, driftBtn.root);
  }

  // Stale / error banners
  if (state.stale) {
    const staleRow = createXrRow(ui, { gap: tokens.space.sm });
    ui.appendChild(
      staleRow,
      ui.createText(
        t(
          'ui.changeModelColors.warningStale',
          'The project changed while this editor was open. Reload to review updated colors.',
        ),
        { fontSize: XR_TYPE.dense, color: C.warn },
      ),
    );
    const reloadBtn = createXrTextButton(ui, {
      label: t('ui.changeModelColors.reload', 'Reload'),
      height: XR_MIN_TARGET,
      fontSize: XR_TYPE.dense,
      onClick: () => ctx.onReload(),
    });
    ui.appendChild(staleRow, reloadBtn.root);
    ui.appendChild(body, staleRow);
  } else if (state.errorMessage) {
    ui.appendChild(body, ui.createText(state.errorMessage, { fontSize: XR_TYPE.dense, color: C.danger }));
  }

  // Quick tools row
  const entries = state.usage?.entries ?? [];
  const assignedCount = entries.filter((e) => e.filamentId !== null).length;
  const toolsRow = createXrRow(ui, { gap: tokens.space.xs });
  if (assignedCount >= 2) {
    ui.appendChild(
      toolsRow,
      createXrTextButton(ui, {
        label: `⇄ ${t('ui.changeModelColors.swap', 'Swap')}`,
        height: XR_MIN_TARGET,
        flexGrow: 1,
        fontSize: XR_TYPE.dense,
        enabled: !state.applying && !state.loading,
        onClick: () => ctx.onSwap(),
      }).root,
    );
  }
  ui.appendChild(
    toolsRow,
    createXrTextButton(ui, {
      label: t('ui.changeModelColors.autoMatch', 'Auto-Match'),
      height: XR_MIN_TARGET,
      flexGrow: 1,
      fontSize: XR_TYPE.dense,
      enabled: !state.applying && !state.loading && entries.length > 0,
      onClick: () => ctx.onAutoMatch(),
    }).root,
  );
  if (state.activeChangeCount > 0) {
    ui.appendChild(
      toolsRow,
      createXrTextButton(ui, {
        label: t('ui.changeModelColors.reset', 'Reset'),
        height: XR_MIN_TARGET,
        fontSize: XR_TYPE.dense,
        enabled: !state.applying,
        onClick: () => ctx.onReset(),
      }).root,
    );
  }
  ui.appendChild(body, toolsRow);

  // Paged rows (or inline paged picker for expanded row)
  const pageCount = Math.max(1, Math.ceil(entries.length / ROWS_PER_PAGE));
  const clampedPage = Math.max(0, Math.min(ctx.page, pageCount - 1));
  const slice = entries.slice(clampedPage * ROWS_PER_PAGE, (clampedPage + 1) * ROWS_PER_PAGE);
  const visibleRowKeys: string[] = [];
  const byId = new Map(state.options.map((o) => [o.id, o]));

  if (entries.length === 0) {
    ui.appendChild(
      body,
      ui.createText(t('ui.changeModelColors.noColors', 'No remappable model colors found in this scope.'), {
        fontSize: XR_TYPE.dense,
        color: C.textMuted,
      }),
    );
  } else {
    for (const entry of slice) {
      const key = entry.filamentId ?? '__unassigned__';
      visibleRowKeys.push(key);
      const srcOpt = entry.filamentId !== null ? byId.get(entry.filamentId) : undefined;
      const dstId = state.draftDestinations.get(entry.filamentId) ?? entry.filamentId;
      const dstOpt = dstId !== null ? byId.get(dstId) : undefined;
      const expanded = ctx.expandedSourceKey === key;

      const row = createXrRow(ui, { gap: tokens.space.xs });
      const swatch = ui.createPanel({
        width: 24,
        height: 24,
        cornerRadius: 12,
        fillColor: srcOpt?.color ?? '#b8bec8',
      });
      ui.appendChild(row, swatch);

      const srcLabel = srcOpt?.name ?? t('ui.changeModelColors.defaultUnassigned', 'Default (Unassigned)');
      const dstLabel = dstOpt?.name ?? t('ui.changeModelColors.defaultUnassigned', 'Default (Unassigned)');
      const counts = describeUsageCounts(entry);
      const rowBtn = createXrTextButton(ui, {
        label: counts ? `${srcLabel} → ${dstLabel} (${counts})` : `${srcLabel} → ${dstLabel}`,
        height: XR_MIN_TARGET,
        flexGrow: 1,
        selected: expanded,
        enabled: !state.applying,
        fontSize: XR_TYPE.dense,
        onClick: () => ctx.onExpandRow(expanded ? null : key),
      });
      ui.appendChild(row, rowBtn.root);
      ui.appendChild(body, row);

      if (expanded) {
        const enabledOptions = state.options.filter((o) => o.enabled);
        const optPages = Math.max(1, Math.ceil(enabledOptions.length / OPTIONS_PER_PAGE));
        const optPage = Math.max(0, Math.min(ctx.optionPage, optPages - 1));
        const optSlice = enabledOptions.slice(optPage * OPTIONS_PER_PAGE, (optPage + 1) * OPTIONS_PER_PAGE);
        const pickerCol = createXrColumn(ui, { gap: tokens.space.xs });
        for (const opt of optSlice) {
          const optRow = createXrRow(ui, { gap: tokens.space.xs });
          ui.appendChild(
            optRow,
            ui.createPanel({
              width: 20,
              height: 20,
              cornerRadius: 10,
              fillColor: opt.color,
            }),
          );
          const tag = opt.kind === 'physical' && opt.toolId !== undefined ? `T${opt.toolId + 1} ` : 'Mix: ';
          ui.appendChild(
            optRow,
            createXrTextButton(ui, {
              label: `${tag}${opt.name}`,
              height: XR_MIN_TARGET,
              flexGrow: 1,
              selected: dstId === opt.id,
              enabled: !state.applying,
              fontSize: XR_TYPE.dense,
              onClick: () => {
                ctx.onSelectDestination(entry.filamentId, opt.id);
                ctx.onExpandRow(null);
              },
            }).root,
          );
          ui.appendChild(pickerCol, optRow);
        }
        if (optPages > 1) {
          const optNav = createXrRow(ui, { gap: tokens.space.xs });
          ui.appendChild(
            optNav,
            createXrTextButton(ui, {
              label: t('ui.changeModelColors.prevPage', 'Prev'),
              height: XR_MIN_TARGET,
              enabled: optPage > 0,
              fontSize: XR_TYPE.dense,
              onClick: () => ctx.onSetOptionPage(optPage - 1),
            }).root,
          );
          ui.appendChild(
            optNav,
            ui.createText(`${optPage + 1} / ${optPages}`, { fontSize: XR_TYPE.dense, color: C.textMuted }),
          );
          ui.appendChild(
            optNav,
            createXrTextButton(ui, {
              label: t('ui.changeModelColors.nextPage', 'Next'),
              height: XR_MIN_TARGET,
              enabled: optPage + 1 < optPages,
              fontSize: XR_TYPE.dense,
              onClick: () => ctx.onSetOptionPage(optPage + 1),
            }).root,
          );
          ui.appendChild(pickerCol, optNav);
        }
        ui.appendChild(body, pickerCol);
      }
    }

    // Explicit Prev / Next paging (zero scroll containers)
    if (pageCount > 1) {
      const navRow = createXrRow(ui, { gap: tokens.space.sm });
      ui.appendChild(
        navRow,
        createXrTextButton(ui, {
          label: t('ui.changeModelColors.prevPage', 'Prev'),
          height: XR_MIN_TARGET,
          enabled: clampedPage > 0,
          fontSize: XR_TYPE.dense,
          onClick: () => ctx.onSetPage(clampedPage - 1),
        }).root,
      );
      ui.appendChild(
        navRow,
        ui.createText(`${clampedPage + 1} / ${pageCount}`, { fontSize: XR_TYPE.dense, color: C.textMuted }),
      );
      ui.appendChild(
        navRow,
        createXrTextButton(ui, {
          label: t('ui.changeModelColors.nextPage', 'Next'),
          height: XR_MIN_TARGET,
          enabled: clampedPage + 1 < pageCount,
          fontSize: XR_TYPE.dense,
          onClick: () => ctx.onSetPage(clampedPage + 1),
        }).root,
      );
      ui.appendChild(body, navRow);
    }
  }

  // Warnings
  if (state.warnings.mergeConflict) {
    ui.appendChild(
      body,
      ui.createText(
        t(
          'ui.changeModelColors.warningMerge',
          'Two or more colors will merge into the same filament; they can only be separated later with Undo.',
        ),
        { fontSize: XR_TYPE.dense, color: C.warn },
      ),
    );
  }
  if (state.warnings.materialMismatch) {
    ui.appendChild(
      body,
      ui.createText(
        t(
          'ui.changeModelColors.warningMaterial',
          'Material mismatch: destination uses a different filament material than the source.',
        ),
        { fontSize: XR_TYPE.dense, color: C.warn },
      ),
    );
  }

  // Footer
  const footer = createXrRow(ui, { gap: tokens.space.sm });
  ui.appendChild(
    footer,
    createXrTextButton(ui, {
      label: t('ui.changeModelColors.cancel', 'Cancel'),
      height: XR_MIN_TARGET,
      flexGrow: 1,
      enabled: !state.applying,
      fontSize: XR_TYPE.dense,
      onClick: () => ctx.onCancel(),
    }).root,
  );
  ui.appendChild(
    footer,
    createXrTextButton(ui, {
      label:
        state.activeChangeCount > 0
          ? t('ui.changeModelColors.applyChanges', 'Apply ({count} changes)', { count: state.activeChangeCount })
          : t('ui.changeModelColors.apply', 'Apply'),
      height: XR_MIN_TARGET,
      flexGrow: 1,
      primary: true,
      enabled: !state.applying && !state.loading && !state.stale && state.activeChangeCount > 0,
      fontSize: XR_TYPE.dense,
      onClick: () => ctx.onApply(),
    }).root,
  );
  ui.appendChild(body, footer);

  return { root, pageCount, visibleRowKeys };
}
