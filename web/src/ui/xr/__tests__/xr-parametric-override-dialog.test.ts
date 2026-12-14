/**
 * Tests for XrParametricOverrideDialog in WebXR.
 */
import assert from 'node:assert/strict';
import { renderXrParametricOverrideDialog } from '../XrParametricOverrideDialog';
import type { XrImageProperties, XrPanelProperties, XrTextProperties, XrUiAdapter } from '../XrUiAdapter';

class FakePanel {
  fillColor: string;
  opacity: number;
  readonly children: (FakePanel | FakeText | FakeImage)[] = [];
  constructor(readonly opts: XrPanelProperties) {
    this.fillColor = String(opts.fillColor ?? '');
    this.opacity = typeof opts.opacity === 'number' ? opts.opacity : 1;
  }
  click(): void {
    this.opts.onClick?.();
  }
  texts(): FakeText[] {
    return this.children.flatMap((c) => (c instanceof FakeText ? [c] : c instanceof FakePanel ? c.texts() : []));
  }
  buttons(): FakePanel[] {
    return this.children.flatMap((c) =>
      c instanceof FakePanel ? [...(c.opts.onClick ? [c] : []), ...c.buttons()] : [],
    );
  }
}

class FakeText {
  constructor(
    public text: string,
    readonly opts: XrTextProperties,
  ) {}
}

class FakeImage {
  constructor(
    public src: string,
    readonly opts: XrImageProperties,
  ) {}
}

const adapter: XrUiAdapter<FakePanel, FakeImage, FakeText> = {
  createPanel: (opts) => new FakePanel(opts),
  createImage: (src, opts) => new FakeImage(src, opts),
  createText: (text, opts) => new FakeText(text, opts),
  appendImage: (panel, image) => {
    panel.children.push(image);
  },
  appendChild: (panel, child) => {
    panel.children.push(child as FakePanel | FakeText | FakeImage);
  },
  setPanelFill: (panel, fill) => {
    panel.fillColor = String(fill);
  },
  setPanelOpacity: (panel, opacity) => {
    panel.opacity = opacity;
  },
  setImageColor: () => {},
  setText: (node, value) => {
    node.text = value;
  },
  setPanelProperties: () => {},
  setTextProperties: () => {},
  clearChildren: (panel) => {
    panel.children.length = 0;
  },
};

const root = adapter.createPanel({});
const clicked: string[] = [];
renderXrParametricOverrideDialog(adapter, root, {
  confirmationId: 'conf-xr-1',
  objectId: 'obj-1',
  objectName: 'Sensor Bracket',
  paintedChannels: ['color', 'seam'],
  paintedTriangleCount: 38,
  modifiedBodyTags: ['housing'],
  addedNonParametricVolumes: ['Modifier 1'],
  onOverwrite: () => clicked.push('overwrite'),
  onForkNewObject: () => clicked.push('fork'),
  onCancel: () => clicked.push('cancel'),
});

const allTexts = root.texts().map((t) => t.text);
assert.ok(allTexts.some((t) => t.includes('Confirm Parametric Overwrite')));
assert.ok(allTexts.some((t) => t.includes('Sensor Bracket')));
assert.ok(allTexts.some((t) => t.includes('color, seam') && t.includes('38 facets')));
assert.ok(allTexts.some((t) => t.includes('housing')));
assert.ok(allTexts.some((t) => t.includes('Modifier 1')));

const buttons = root.buttons();
const clickLabel = (label: string) => {
  const btn = buttons.find((b) => b.texts().some((t) => t.text === label));
  assert.ok(btn, `missing XR button ${label}`);
  btn.click();
};
clickLabel('Cancel');
clickLabel('Fork as New Object');
clickLabel('Overwrite');
assert.deepEqual(clicked, ['cancel', 'fork', 'overwrite']);

console.log('xr-parametric-override-dialog tests passed');
