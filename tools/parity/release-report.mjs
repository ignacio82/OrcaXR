#!/usr/bin/env node

/**
 * The release report P12.6 asks for (P12.6, P12.2, P12.5).
 *
 * P12.6's acceptance cannot be met yet — it requires every task to be `[x]` and
 * four human gates that no code can satisfy. Its *deliverable* can be, and
 * should be built first rather than last: the reviewer P12.2 wants and the
 * security sign-off P12.5 wants both need something to review, and until now
 * the only artifact was a 3,400-line plan document.
 *
 * So this generates the report from the manifests rather than from prose. Task
 * states, evidence rows, upstream and artifact hashes, upstream drift, and the
 * exit gates are all read from files that other checks already keep honest.
 *
 * The report's most important section is the one that says the claim cannot be
 * made. A release report that reads as a summary of achievements is the exact
 * document that gets skimmed and quoted; this one leads with what is unproven,
 * because the reader who matters is deciding whether to trust it.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST_PATH, canonicalJson } from "./extract.mjs";
import { DRIFT_PATH } from "./drift.mjs";
import {
  REPOSITORY_ROOT,
  UPSTREAM_COMMIT,
  UPSTREAM_REPOSITORY,
} from "./source.mjs";

const PLAN_PATH = resolve(REPOSITORY_ROOT, "docs", "parity.md");
const SURFACE_MAP_PATH = resolve(
  REPOSITORY_ROOT,
  "tools",
  "parity",
  "surface-map.json",
);
const CAPABILITIES_PATH = resolve(
  REPOSITORY_ROOT,
  "core",
  "crates",
  "orcaxr-contracts",
  "src",
  "capabilities",
  "generated.rs",
);
const ANDROID_ACTIONS_PATH = resolve(
  REPOSITORY_ROOT,
  "android",
  "app",
  "src",
  "main",
  "java",
  "dev",
  "orcaxr",
  "nativeapp",
  "shell",
  "ActionTexts.kt",
);
const ANDROID_XR_UI_DIR = resolve(
  REPOSITORY_ROOT,
  "android",
  "app",
  "src",
  "main",
  "java",
  "dev",
  "orcaxr",
  "nativeapp",
  "xr",
  "ui",
);
export const REPORT_PATH = resolve(
  REPOSITORY_ROOT,
  "docs",
  "parity",
  "release-report.json",
);

/**
 * Projection actions supported natively by Android's FilamentScene viewport
 * (`perspectiveOn` / `autoPerspectiveOn` in ProjectModel.kt), while Web/WebXR
 * leaves them unavailable per ADAPT-14 because `xb.core.camera` owns projection.
 */
const ANDROID_NATIVE_VIEWPORT_ACTIONS = new Set([
  "view_perspective_toggle",
  "view_auto_perspective",
]);

export function readCatalog(capabilitiesPath = CAPABILITIES_PATH) {
  if (!existsSync(capabilitiesPath)) return null;
  const gen = readFileSync(capabilitiesPath, "utf8");
  const actionRegex =
    /Action\s*\{\s*id:\s*"([^"]+)",[\s\S]*?surfaces:\s*&\[([^\]]*)\],[\s\S]*?status:\s*Status::(\w+),[\s\S]*?xr_unsupported_reason:\s*(None|Some\([^)]+\)),/g;
  const catalog = new Map();
  let match;
  while ((match = actionRegex.exec(gen)) !== null) {
    const surfaces = [...match[2].matchAll(/Surface::(\w+)/g)].map((m) => m[1]);
    catalog.set(match[1], {
      id: match[1],
      surfaces,
      status: match[3].toLowerCase(),
      xrExcluded: match[4] !== "None",
    });
  }
  return catalog;
}

export function readAndroidActions(androidActionsPath = ANDROID_ACTIONS_PATH) {
  if (!existsSync(androidActionsPath)) return new Set();
  const text = readFileSync(androidActionsPath, "utf8");
  const match = text.match(
    /val LABELS: Map<String, Int> = mapOf\(([\s\S]*?)\n    \)/,
  );
  if (!match) return new Set();
  return new Set(
    [...match[1].matchAll(/"([a-z0-9_]+)"\s*to/g)].map((m) => m[1]),
  );
}

export function readAndroidXrActions({
  capabilitiesPath = CAPABILITIES_PATH,
  androidActionsPath = ANDROID_ACTIONS_PATH,
  androidXrUiDir = ANDROID_XR_UI_DIR,
} = {}) {
  const catalog = readCatalog(capabilitiesPath);
  const androidActions = readAndroidActions(androidActionsPath);
  if (!catalog || androidActions.size === 0) return new Set();

  const cockpitPath = resolve(androidXrUiDir, "SpatialCockpit.kt");
  const menuBarPath = resolve(androidXrUiDir, "SpatialMenuBar.kt");
  const toolRailPath = resolve(androidXrUiDir, "SpatialToolRail.kt");
  const inspectorPath = resolve(androidXrUiDir, "SpatialInspector.kt");
  if (
    !existsSync(cockpitPath) ||
    !existsSync(menuBarPath) ||
    !existsSync(toolRailPath) ||
    !existsSync(inspectorPath)
  ) {
    return new Set();
  }

  const cockpit = readFileSync(cockpitPath, "utf8");
  const menuBar = readFileSync(menuBarPath, "utf8");
  const toolRail = readFileSync(toolRailPath, "utf8");
  const inspector = readFileSync(inspectorPath, "utf8");

  const mainPanelReachable =
    cockpit.includes("SpatialMainPanel") || cockpit.includes("content(");
  const surfaceReachable = {
    XrToolbar:
      (cockpit.includes("SpatialToolRail") ||
        cockpit.includes("SpatialLeftDock")) &&
      toolRail.includes("LocalActionRunner"),
    XrMenu:
      cockpit.includes("SpatialMenuBar") &&
      menuBar.includes("LocalActionRunner"),
    XrPrimary:
      cockpit.includes("SpatialMenuBar") &&
      menuBar.includes("LocalActionRunner"),
    XrInspector:
      cockpit.includes("SpatialInspector") &&
      inspector.includes("LocalActionRunner"),
    XrContext:
      cockpit.includes("SpatialInspector") &&
      inspector.includes("LocalActionRunner"),
    XrScene: mainPanelReachable,
    DomScene: mainPanelReachable,
    DomPrimary: mainPanelReachable,
    DomToolbar: mainPanelReachable,
    DomMenu: mainPanelReachable,
    DomInspector: mainPanelReachable,
    DomContext: mainPanelReachable,
    CommandPalette:
      cockpit.includes("SpatialMenuBar") &&
      menuBar.includes("LocalCommandPalette"),
  };

  const xrActions = new Set();
  for (const [id, act] of catalog) {
    if (!androidActions.has(id)) continue;
    // WebXR DOM exclusions (`act.xrExcluded`) reflect browser DOM overlays;
    // Android XR SpatialCockpit renders Compose screens and AlertDialogs inside Subspace.
    if (
      act.status !== "implemented" &&
      act.status !== "partial" &&
      !ANDROID_NATIVE_VIEWPORT_ACTIONS.has(id)
    ) {
      continue;
    }
    if (act.surfaces.some((s) => surfaceReachable[s])) {
      xrActions.add(id);
    }
  }
  return xrActions;
}


/**
 * The four conditions §12 gates the parity claim on, none of which code can
 * satisfy. Named individually rather than counted, so a report cannot say
 * "3 of 4" and leave the reader guessing which one is missing.
 */
const HUMAN_GATES = Object.freeze([
  {
    id: "P12.2",
    what: "An independent reviewer who did not implement the work runs the coverage matrix",
  },
  {
    id: "P12.4",
    what: "Target hardware qualification on recorded U1 and Elegoo CC firmware",
  },
  { id: "P8.6", what: "Supervised calibration prints on both target printers" },
  { id: "P12.5", what: "Release quality and security review sign-off" },
  {
    id: "P10.5",
    what: "A Galaxy XR headset session against the acceptance matrix",
  },
]);

/** Task id, state, and title, read from the plan's own checkboxes. */
export function readTasks(plan) {
  const tasks = [];
  for (const match of plan.matchAll(
    /^- \[( |~|x|!)\] \*\*(P\d+(?:\.\d+)*) — ([^*]+)\*\*/gm,
  )) {
    tasks.push({
      id: match[2],
      state: match[1] === " " ? "unstarted" : match[1],
      title: match[3].trim(),
    });
  }
  return tasks;
}

/**
 * Expand a task reference that may be a range.
 *
 * Evidence rows write `P1.1–P1.3` as often as `P1.1, P1.2, P1.3`, and reading
 * the range as one opaque token reports the tasks inside it as uncovered. The
 * first run of this tool did exactly that and named `P1.1` as complete with no
 * evidence, which `EVID-003` plainly covers — a false alarm in the one section
 * a reviewer is meant to trust most.
 */
function expandTaskRange(token) {
  const range = /^(P\d+)\.(\d+)[–-](?:P\d+\.)?(\d+)$/.exec(token);
  if (!range) return [token];
  const [, phase, from, to] = range;
  const start = Number(from);
  const end = Number(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return [token];
  const out = [];
  for (let index = start; index <= end; index += 1)
    out.push(`${phase}.${index}`);
  return out;
}

/** Evidence rows, by the tasks they claim to cover. */
export function readEvidence(plan) {
  const rows = [];
  for (const match of plan.matchAll(/^\| `(EVID-\d+)` \| ([^|]+) \|/gm)) {
    rows.push({
      id: match[1],
      tasks: match[2]
        .split(",")
        .map((task) => task.trim().replace(/`/g, ""))
        .filter(Boolean)
        .flatMap(expandTaskRange),
    });
  }
  return rows;
}

function hashesFor(root) {
  const entries = execFileSync(
    "git",
    ["-C", REPOSITORY_ROOT, "ls-tree", "-r", "-z", "HEAD", "--", root],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  )
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      return { path, blob: meta.split(" ")[2] };
    });
  return { count: entries.length, entries };
}

/**
 * Evidence ids a commit message claims that the table does not carry.
 *
 * Pure, and separate from the git call, so the detection can be exercised
 * rather than only ever observed passing — a guard nobody has seen fire is
 * indistinguishable from one that cannot.
 */
export function findUnrecordedClaims(log, recordedIds) {
  const recorded = new Set(recordedIds);
  const claimed = new Set();
  for (const match of log.matchAll(/Recorded as (EVID-\d+)/g))
    claimed.add(match[1]);
  return [...claimed].filter((id) => !recorded.has(id)).sort();
}

/**
 * How each upstream menu item is answered here (P11.2).
 *
 * Counted rather than listed, because the list is 162 rows and the reviewer's
 * question is smaller: how much of the upstream surface is reached, how much is
 * deliberately different, and how much is simply missing. The distinction
 * between the last two is the one that matters — an adaptation says the item
 * will not arrive, an absence says it has not arrived yet — so they are never
 * summed together.
 */
function surfaceClassification() {
  if (!existsSync(SURFACE_MAP_PATH)) return null;
  const map = JSON.parse(readFileSync(SURFACE_MAP_PATH, "utf8"));
  const byKind = {};
  for (const entry of Object.values(map.mappings)) {
    byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1;
  }
  return {
    family: map.family,
    items: Object.keys(map.mappings).length,
    byKind,
    absent: Object.entries(map.mappings)
      .filter(([, entry]) => entry.kind === "absent")
      .map(([key, entry]) => ({ item: key, owedBy: entry.task }))
      .sort((left, right) => left.item.localeCompare(right.item, "en")),
  };
}

/**
 * Distinguish web DOM, WebXR, Android flat, and Android XR support and evidence.
 * An implemented web handler cannot automatically mark Android implemented.
 */
export function targetClassification({
  surfaceMapPath = SURFACE_MAP_PATH,
  capabilitiesPath = CAPABILITIES_PATH,
  androidActionsPath = ANDROID_ACTIONS_PATH,
} = {}) {
  if (!existsSync(surfaceMapPath)) return null;
  const map = JSON.parse(readFileSync(surfaceMapPath, "utf8"));
  const catalog = readCatalog(capabilitiesPath);
  const androidActions = readAndroidActions(androidActionsPath);
  const androidXrActions = readAndroidXrActions({
    capabilitiesPath,
    androidActionsPath,
  });

  const menuEntries = Object.entries(map.mappings);
  const actionEntries = menuEntries.filter(([, entry]) => entry.kind === "action");

  function evaluateTarget(isActionSupported) {
    let supported = 0;
    let unavailable = 0;
    const absentItems = [];

    for (const [key, entry] of menuEntries) {
      if (entry.kind === "absent") {
        absentItems.push({ item: key, owedBy: entry.task, reason: entry.reason });
      } else if (entry.kind === "action") {
        if (isActionSupported(entry.action)) {
          supported++;
        } else {
          unavailable++;
          absentItems.push({
            item: key,
            action: entry.action,
            reason: "Action not supported on this target",
          });
        }
      }
    }
    absentItems.sort((a, b) => a.item.localeCompare(b.item, "en"));
    return { supported, unavailable, absentCount: absentItems.length, absent: absentItems };
  }

  const webDom = evaluateTarget((id) => {
    const act = catalog?.get(id);
    return act ? act.status === "implemented" || act.status === "partial" : false;
  });

  const webXr = evaluateTarget((id) => {
    const act = catalog?.get(id);
    return act
      ? (act.status === "implemented" || act.status === "partial") && !act.xrExcluded
      : false;
  });

  const androidFlat = evaluateTarget((id) => {
    const act = catalog?.get(id);
    if (!act || !androidActions.has(id)) return false;
    return (
      act.status === "implemented" ||
      act.status === "partial" ||
      ANDROID_NATIVE_VIEWPORT_ACTIONS.has(id)
    );
  });

  const androidXr = evaluateTarget((id) => androidXrActions.has(id));

  let catWebDomImpl = 0, catWebDomUnavail = 0;
  let catWebXrImpl = 0, catWebXrUnavail = 0;
  let catAndroidFlatImpl = 0, catAndroidFlatUnavail = 0;
  let catAndroidXrImpl = 0, catAndroidXrUnavail = 0;

  if (catalog) {
    for (const [id, act] of catalog) {
      const isWeb = act.status === "implemented" || act.status === "partial";
      const isAndroidSupported = isWeb || ANDROID_NATIVE_VIEWPORT_ACTIONS.has(id);
      if (isWeb) catWebDomImpl++; else catWebDomUnavail++;
      if (isWeb && !act.xrExcluded) catWebXrImpl++; else catWebXrUnavail++;
      if (isAndroidSupported && androidActions.has(id)) catAndroidFlatImpl++; else catAndroidFlatUnavail++;
      if (androidXrActions.has(id)) catAndroidXrImpl++; else catAndroidXrUnavail++;
    }
  }

  return {
    upstreamMapped: {
      total: menuEntries.length,
      actionCount: actionEntries.length,
      targets: {
        webDom: { supported: webDom.supported, unavailable: webDom.unavailable, absentCount: webDom.absentCount },
        webXr: { supported: webXr.supported, unavailable: webXr.unavailable, absentCount: webXr.absentCount },
        androidFlat: { supported: androidFlat.supported, unavailable: androidFlat.unavailable, absentCount: androidFlat.absentCount },
        androidXr: { supported: androidXr.supported, unavailable: androidXr.unavailable, absentCount: androidXr.absentCount },
      },
      absentByTarget: {
        webDom: webDom.absent,
        webXr: webXr.absent,
        androidFlat: androidFlat.absent,
        androidXr: androidXr.absent,
      },
    },
    catalog: {
      total: catalog ? catalog.size : 0,
      targets: {
        webDom: { implemented: catWebDomImpl, unavailable: catWebDomUnavail },
        webXr: { implemented: catWebXrImpl, unavailable: catWebXrUnavail },
        androidFlat: { implemented: catAndroidFlatImpl, unavailable: catAndroidFlatUnavail },
        androidXr: { implemented: catAndroidXrImpl, unavailable: catAndroidXrUnavail },
      },
    },
  };
}


export function buildReleaseReport() {
  const plan = readFileSync(PLAN_PATH, "utf8");
  const tasks = readTasks(plan);
  const evidence = readEvidence(plan);
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const drift = existsSync(DRIFT_PATH)
    ? JSON.parse(readFileSync(DRIFT_PATH, "utf8"))
    : null;

  const covered = new Set(evidence.flatMap((row) => row.tasks));
  const byState = {};
  for (const task of tasks)
    byState[task.state] = (byState[task.state] ?? 0) + 1;

  // A task claimed complete with nothing recorded against it is the one thing a
  // reviewer most needs pointed out, so it is computed rather than narrated.
  const completeWithoutEvidence = tasks
    .filter((task) => task.state === "x" && !covered.has(task.id))
    .map((task) => task.id);

  // Evidence ids claimed by a commit message but never written into the table.
  // Three times this session a generated docs edit failed on a stale anchor
  // while an `&&` chain committed the code anyway, so a commit said "Recorded
  // as EVID-nnn" and nothing was. Each was caught by reading the output; this
  // catches it without anyone having to.
  const log = execFileSync(
    "git",
    ["-C", REPOSITORY_ROOT, "log", "--format=%B", "-n", "200"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const claimedButUnrecorded = findUnrecordedClaims(
    log,
    evidence.map((row) => row.id),
  );

  return {
    schemaVersion: 1,
    // Deliberately first: a reader who stops after one section should stop
    // knowing the claim is not made.
    claim: {
      parityClaimPermitted: false,
      why: "P12.6 permits the full-parity claim only after every gate is verified; none of the human gates below has been.",
      humanGatesOutstanding: HUMAN_GATES,
    },
    tasks: {
      total: tasks.length,
      byState,
      unstarted: tasks
        .filter((task) => task.state === "unstarted")
        .map((task) => task.id),
      completeWithoutEvidence,
    },
    integrity: { claimedButUnrecorded },
    surfaces: surfaceClassification(),
    targets: targetClassification(),
    evidence: { rows: evidence.length, tasksCovered: covered.size },
    upstream: {
      repository: UPSTREAM_REPOSITORY,
      commit: UPSTREAM_COMMIT,
      inventoryLeaves: manifest.counts.total,
      families: Object.keys(manifest.inventory).length,
      sourceFiles: manifest.sourceFiles.length,
      drift: drift
        ? {
            pinnedTag: drift.pinned?.tag ?? null,
            latestTag: drift.latest?.tag ?? null,
            releasesBehind: drift.pinned?.releasesBehind ?? null,
            changedSourceFiles: drift.drift?.sourceFiles?.changed?.length ?? 0,
            deltasDispositioned: Object.values(drift.dispositions ?? {}).every(
              Boolean,
            ),
          }
        : null,
    },
    artifacts: {
      engine: hashesFor("web/public/slicer"),
      patches: hashesFor("server/patches"),
      calibrationGeometry: hashesFor("web/public/calibration"),
    },
  };
}

export function main(argv = process.argv.slice(2)) {
  const check = argv.includes("--check");
  const report = buildReleaseReport();
  const text = canonicalJson(report);
  if (check) {
    if (!existsSync(REPORT_PATH))
      throw new Error(
        `No release report at ${REPORT_PATH}. Run without --check.`,
      );
    if (readFileSync(REPORT_PATH, "utf8") !== text) {
      throw new Error("The committed release report is stale; regenerate it.");
    }
  } else {
    writeFileSync(REPORT_PATH, text);
  }
  const t = report.targets?.upstreamMapped?.targets;
  console.log(
    `Release report: parity claim ${report.claim.parityClaimPermitted ? "PERMITTED" : "NOT permitted"}; ` +
      `${report.claim.humanGatesOutstanding.length} human gate(s) outstanding; ` +
      `${report.tasks.total} tasks (${report.tasks.byState.x ?? 0} complete, ${report.tasks.unstarted.length} unstarted); ` +
      `${report.evidence.rows} evidence rows.` +
      (t
        ? `\nTargets (upstream menu actions): Web DOM ${t.webDom.supported}/${report.targets.upstreamMapped.actionCount}, ` +
          `WebXR ${t.webXr.supported}/${report.targets.upstreamMapped.actionCount}, ` +
          `Android Flat ${t.androidFlat.supported}/${report.targets.upstreamMapped.actionCount}, ` +
          `Android XR ${t.androidXr.supported}/${report.targets.upstreamMapped.actionCount}.`
        : ""),
  );
  if (report.integrity.claimedButUnrecorded.length > 0) {
    throw new Error(
      `Commit messages claim evidence that the table does not carry: ${report.integrity.claimedButUnrecorded.join(", ")}`,
    );
  }
  if (report.tasks.completeWithoutEvidence.length > 0) {
    console.log(
      `Complete without evidence: ${report.tasks.completeWithoutEvidence.join(", ")}`,
    );
  }
  return report;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    main();
  } catch (error) {
    console.error(`parity release-report: ${error.message}`);
    process.exitCode = 1;
  }
}
