import type { ActionDefinition as Action } from '../ActionRegistry';

/** Contextual Objects-tree intents shared by DOM, future XR, and automation adapters. */
export const objectsActions: Action[] = [
  {
    id: 'objects_select',
    label: 'Select Objects row',
    icon: 'scene',
    group: 'scene',
    disclosure: 'inspector',
    hint: 'Synchronize a typed Objects-tree selection with the canonical scene',
    run: (ctx, invocation) => {
      const request = invocation.objectsSelection;
      if (!request) {
        ctx.reportCapabilityUnavailable('Select Objects row', 'Choose a row in the Objects panel.');
        return;
      }
      ctx.selectObjectsTreeEntities(request.refs, request.primary);
    },
  },
  {
    id: 'objects_rename',
    label: 'Rename object or part',
    icon: 'edit',
    group: 'edit',
    disclosure: 'inspector',
    hint: 'Rename the selected canonical object or part',
    run: (ctx, invocation) => {
      const request = invocation.objectsRename;
      if (!request) {
        ctx.reportCapabilityUnavailable('Rename object or part', 'Choose Rename on an object or part row.');
        return;
      }
      return ctx.renameObjectsTreeEntity(request.entity, request.name);
    },
  },
  {
    id: 'objects_reveal',
    label: 'Reveal object in scene',
    icon: 'view',
    group: 'view',
    disclosure: 'inspector',
    hint: 'Activate and frame the canonical scene entity represented by an Objects row',
    run: (ctx, invocation) => {
      if (!invocation.objectsReveal) {
        ctx.reportCapabilityUnavailable('Reveal object in scene', 'Choose Reveal on an Objects row.');
        return;
      }
      return ctx.revealObjectsTreeEntity(invocation.objectsReveal);
    },
  },
  {
    id: 'objects_assign_filament',
    label: 'Assign filament to Objects selection',
    icon: 'filament',
    group: 'filament',
    disclosure: 'inspector',
    mcpTool: 'assign_filament_to_selection',
    hint: 'Assign a stable physical or mixed filament to selected objects, parts, or height ranges',
    run: (ctx, invocation) => {
      const request = invocation.objectsFilamentAssignment;
      if (!request) {
        ctx.reportCapabilityUnavailable(
          'Assign filament to Objects selection',
          'Choose a filament for an assignable Objects selection.',
        );
        return;
      }
      return ctx.assignObjectsTreeFilament(request.entities, request.filamentId, request);
    },
  },
  {
    id: 'filament_remap',
    label: 'Merge with filament',
    icon: 'filament',
    group: 'filament',
    disclosure: 'inspector',
    hint: 'Remap one or more filaments to a target filament across all objects, annotations, and wipes',
    run: (ctx, invocation) => {
      const request = invocation.filamentRemap;
      if (!request) {
        ctx.reportCapabilityUnavailable('Merge with filament', 'Choose source and target filaments to merge.');
        return;
      }
      return ctx.remapFilaments(request.sourceIds, request.destinationId);
    },
  },
  {
    id: 'model_remap_colors',
    mcpTool: 'remap_filaments',
    label: 'Change Model Colors',
    icon: 'palette',
    group: 'filament',
    disclosure: 'toolbar',
    menuSection: 'tools',
    context: ['object'],
    hint: 'Simultaneously swap or remap model colors to physical or virtual filaments with live preview',
    isEnabled: (s) => s.modelCount > 0 && s.mode === 'prepare',
    run: (ctx, invocation, surface) => {
      ctx.openChangeModelColors({
        ...(invocation.changeModelColorsScope ? { scope: invocation.changeModelColorsScope } : {}),
        ...(surface ? { surface } : {}),
      });
    },
  },
  {
    id: 'objects_convert_volume_role',
    label: 'Convert semantic volume role',
    icon: 'modifier',
    group: 'scene',
    disclosure: 'inspector',
    hint: 'Convert one existing canonical part between supported semantic volume roles',
    run: (ctx, invocation) => {
      if (!invocation.semanticVolumeRole) {
        ctx.reportCapabilityUnavailable('Convert semantic volume role', 'Select a part and choose a compatible role.');
        return;
      }
      return ctx.convertSemanticVolumeRole(invocation.semanticVolumeRole);
    },
  },
  {
    id: 'layer_event_mutate',
    label: 'Author layer events',
    icon: 'layers_edit',
    group: 'slice',
    disclosure: 'inspector',
    hint: 'Add, edit, or delete a pause, colour change, or custom G-code at an exact height',
    run: (ctx, invocation) => {
      if (!invocation.layerEventMutation) {
        ctx.reportCapabilityUnavailable('Author layer events', 'Choose a layer event to add, edit, or delete.');
        return;
      }
      return ctx.mutateLayerEvent(invocation.layerEventMutation);
    },
  },
  {
    id: 'objects_edit_layer_range',
    label: 'Edit object height ranges',
    icon: 'height_range',
    group: 'scene',
    disclosure: 'inspector',
    hint: 'Add, edit, split, merge, or delete one canonical object height range',
    run: (ctx, invocation) => {
      if (!invocation.semanticLayerRange) {
        ctx.reportCapabilityUnavailable(
          'Edit object height ranges',
          'Select an object and choose a height-range edit.',
        );
        return;
      }
      return ctx.editSemanticLayerRange(invocation.semanticLayerRange);
    },
  },
];
