/**
 * The decision of the image vulnerability scan (046 design D7, Resolved
 * decision Q48). `image-scan.sh` runs Grype over each image's SBOM with JSON
 * output and hands the results to this script, which fails on a High or
 * Critical match that has a fixed version, unless an unexpired row of the
 * audited waivers table of `docs/security/dependencies.md` names both the
 * advisory and the package. Grype's own `--fail-on` is never used, because it
 * would also fail on a waived finding.
 *
 * Usage: `tsx scripts/ci/image-scan-findings.ts <grype.json>...`.
 */
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isRecord, safeCopy } from './safe-json.js';

export interface ImageScanWaiver {
  /** The advisory ID the Advisory cell starts with (GHSA-…, CVE-… or a Go GO-YYYY-N…). */
  advisory: string;
  /** The backticked package names of the Package cell. */
  packages: readonly string[];
  /** The first YYYY-MM-DD of the Expiry cell; the waiver holds through that day. */
  expiry: string;
}

export interface ImageScanFinding {
  /** `artifact.name` */
  package: string;
  /** `artifact.version` */
  version: string;
  /** `vulnerability.id` */
  advisory: string;
  /** `vulnerability.severity` */
  severity: string;
  /** `vulnerability.fix.versions` */
  fixedIn: readonly string[];
}

const DEPENDENCIES_PATH = fileURLToPath(
  new URL('../../docs/security/dependencies.md', import.meta.url),
);
const WAIVER_SECTION = '## Audited waiver path for `pnpm audit`';
const WAIVERS_TABLE = '### Waivers table';

/** A GHSA id, a CVE id, or a Go vulnerability id (`GO-2026-7051`), at the start of the cell. */
const ADVISORY_ID = /^(?:GHSA(?:-[0-9a-z]{4}){3}|CVE-\d{4}-\d{4,}|GO-\d{4}-\d{4,})\b/i;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
/**
 * A backticked span that is a package name (`picomatch`, `@scope/name`) or a Go
 * module path (`golang.org/x/net`), not a filesystem path: no spaces, no leading
 * `/`, and no `.` or `..` segment, so `./foo` and `../foo` are refused.
 */
const PACKAGE_NAME =
  /^(?:@[\w.-]+\/[\w.+-]+|(?!\.\.?(?:\/|$))[\w.+-]+(?:\/(?!\.\.?(?:\/|$))[\w.+-]+)*)$/;
const BLOCKING_SEVERITIES: ReadonlySet<string> = new Set(['high', 'critical']);
/** Checked before parsing; a Grype result of a whole image is a few megabytes. */
const MAX_REPORT_BYTES = 128 * 1024 * 1024;

function notAGrypeResult(): never {
  throw new Error('image-scan: the report is not a Grype JSON result');
}

/** The cells of a Markdown table row, split on unescaped pipes. */
function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/** The lines of the waivers table, header and separator included. */
function waiverTableLines(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const sectionAt = lines.findIndex((line) => line.trim() === WAIVER_SECTION);
  if (sectionAt === -1) return [];
  const sectionEnd = lines.findIndex((line, i) => i > sectionAt && /^#{1,2} /.test(line));
  const section = lines.slice(sectionAt + 1, sectionEnd === -1 ? undefined : sectionEnd);
  const tableAt = section.findIndex((line) => line.trim() === WAIVERS_TABLE);
  if (tableAt === -1) return [];
  const tableEnd = section.findIndex((line, i) => i > tableAt && /^#{1,3} /.test(line));
  return section
    .slice(tableAt + 1, tableEnd === -1 ? undefined : tableEnd)
    .filter((line) => line.trim().startsWith('|'));
}

/**
 * The waivers of the "Waivers table" under "Audited waiver path for `pnpm
 * audit`", and of no other table. A row with no advisory ID, no package name
 * or no expiry date is not a waiver ("A waiver without an expiry is not
 * accepted").
 */
export function parseWaivers(markdown: string): readonly ImageScanWaiver[] {
  const [header, separator, ...rows] = waiverTableLines(markdown);
  if (header === undefined || separator === undefined) return [];
  const columns = cells(header).map((cell) => cell.toLowerCase());
  const advisoryAt = columns.indexOf('advisory');
  const packageAt = columns.indexOf('package');
  const expiryAt = columns.indexOf('expiry');
  if (advisoryAt === -1 || packageAt === -1 || expiryAt === -1) return [];

  const waivers: ImageScanWaiver[] = [];
  for (const row of rows) {
    const rowCells = cells(row);
    const advisory = ADVISORY_ID.exec(rowCells[advisoryAt] ?? '')?.[0];
    const expiry = ISO_DATE.exec(rowCells[expiryAt] ?? '')?.[0];
    const packages = [...(rowCells[packageAt] ?? '').matchAll(/`([^`]+)`/g)]
      .map((span) => (span[1] ?? '').trim())
      .filter((name) => PACKAGE_NAME.test(name));
    if (advisory === undefined || expiry === undefined || packages.length === 0) continue;
    waivers.push(Object.freeze({ advisory, packages: Object.freeze(packages), expiry }));
  }
  return Object.freeze(waivers);
}

/** The waivers of `docs/security/dependencies.md`: the only waiver source. */
export function readWaivers(): readonly ImageScanWaiver[] {
  return parseWaivers(readFileSync(DEPENDENCIES_PATH, 'utf8'));
}

function stringField(record: unknown, key: string): string {
  const value = isRecord(record) ? record[key] : undefined;
  if (typeof value !== 'string') notAGrypeResult();
  return value;
}

function toFinding(match: unknown): { finding: ImageScanFinding; fixState: string } {
  if (!isRecord(match)) notAGrypeResult();
  const { vulnerability, artifact } = match;
  const fix = isRecord(vulnerability) ? vulnerability['fix'] : undefined;
  const versions = isRecord(fix) ? fix['versions'] : undefined;
  const fixedIn: unknown[] = Array.isArray(versions) ? versions : [];
  if (!fixedIn.every((version) => typeof version === 'string')) notAGrypeResult();
  return {
    finding: {
      package: stringField(artifact, 'name'),
      version: stringField(artifact, 'version'),
      advisory: stringField(vulnerability, 'id'),
      severity: stringField(vulnerability, 'severity'),
      fixedIn,
    },
    fixState: stringField(fix, 'state'),
  };
}

function isWaived(
  finding: ImageScanFinding,
  waivers: readonly ImageScanWaiver[],
  today: string,
): boolean {
  return waivers.some(
    (waiver) =>
      waiver.advisory.toUpperCase() === finding.advisory.toUpperCase() &&
      waiver.packages.includes(finding.package) &&
      today <= waiver.expiry,
  );
}

/**
 * The matches of one Grype JSON result that block the job: severity High or
 * Critical, fix state `fixed`, and no waiver naming the advisory and the
 * package that is unexpired on `today` (YYYY-MM-DD). Throws on a report that
 * is not a Grype result: fail closed.
 */
export function blockingFindings(
  report: unknown,
  waivers: readonly ImageScanWaiver[],
  today: string,
): readonly ImageScanFinding[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new Error('image-scan: today is not a YYYY-MM-DD date');
  }
  const copy = safeCopy(report, notAGrypeResult);
  const matches = isRecord(copy) ? copy['matches'] : undefined;
  if (!Array.isArray(matches)) notAGrypeResult();

  const blocking = new Map<string, ImageScanFinding>();
  for (const match of matches as unknown[]) {
    const { finding, fixState } = toFinding(match);
    if (!BLOCKING_SEVERITIES.has(finding.severity.toLowerCase())) continue;
    if (fixState !== 'fixed') continue;
    if (isWaived(finding, waivers, today)) continue;
    // One package can match the same advisory at several locations.
    blocking.set(`${finding.package}\0${finding.version}\0${finding.advisory}`, finding);
  }
  return [...blocking.values()];
}

/** Printable text only, so a crafted SBOM cannot inject lines or terminal escapes. */
function printable(text: string): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}]/gu, '?');
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}

/** One output line naming the package, its version, the advisory and the severity. */
function describeFinding(finding: ImageScanFinding): string {
  const fixed = finding.fixedIn.length > 0 ? `, fixed in ${finding.fixedIn.join(', ')}` : '';
  return printable(
    `${finding.package} ${finding.version}: ${finding.advisory} (${finding.severity}${fixed})`,
  );
}

/**
 * Throws an Error naming the package and the advisory of every blocking
 * finding, or the unreadable report; returns when nothing blocks.
 */
export function assertNoBlockingFindings(
  report: unknown,
  waivers: readonly ImageScanWaiver[],
  today: string,
): void {
  const findings = blockingFindings(report, waivers, today);
  if (findings.length === 0) return;
  throw new Error(
    [
      `image-scan: ${String(findings.length)} fixable high or critical finding(s) with no audited waiver:`,
      ...findings.map((finding) => `  ${describeFinding(finding)}`),
    ].join('\n'),
  );
}

/** Reads one Grype JSON result; any read or parse error becomes a fixed message. */
function readReport(path: string): unknown {
  try {
    if (statSync(path).size > MAX_REPORT_BYTES) notAGrypeResult();
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // A JSON syntax error quotes the file; only the fixed message leaves.
    notAGrypeResult();
  }
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error('usage: image-scan-findings.ts <grype.json>...');
    process.exit(2);
  }
  const today = new Date().toISOString().slice(0, 10);
  let waivers: readonly ImageScanWaiver[];
  try {
    waivers = readWaivers();
  } catch {
    console.error('ERROR: image-scan: docs/security/dependencies.md could not be read');
    process.exit(1);
  }

  let failed = false;
  for (const path of paths) {
    const name = printable(path);
    let findings: readonly ImageScanFinding[];
    try {
      findings = blockingFindings(readReport(path), waivers, today);
    } catch {
      console.error(`ERROR: image-scan: ${name} is not a readable Grype JSON result`);
      failed = true;
      continue;
    }
    for (const finding of findings) {
      console.error(`BLOCKING: ${describeFinding(finding)} [${name}]`);
    }
    if (findings.length > 0) failed = true;
  }

  if (failed) {
    console.error(
      'ERROR: image-scan: fix each blocking finding, or waive it through the audited waiver path of docs/security/dependencies.md',
    );
    process.exit(1);
  }
  console.log(
    `image-scan: no fixable high or critical finding in ${String(paths.length)} result(s)`,
  );
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  main();
}
