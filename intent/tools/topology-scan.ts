/**
 * AST-based repository topology scanner (zero regex scanners, B2/C2).
 * Emits JSON conforming strictly to tools/brownfield-advisor/topology_schema.json.
 *
 *   node tools/topology-scan.ts [--root <dir>] [--name <repo_name>] [--out <file>]
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import ts from 'typescript';

export interface DefectSignals {
  silent_exception_swallows: number;
  float_currency_drifts: number;
  hardcoded_secrets: number;
}

export interface LicenseAlert {
  file: string;
  finding: string;
}

export interface RepoTopology {
  repo_name: string;
  prod_loc: number;
  routes: number;
  ui_screens: number;
  db_models: number;
  batch_jobs: number;
  external_dependencies: string[];
  defect_signals: DefectSignals;
  inbound_license_alerts: LicenseAlert[];
  has_mutation_testing: boolean;
  has_e2e_journeys: boolean;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.pytest_cache', 'coverage']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function isTestFile(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.includes('.test.') || lower.includes('.spec.') || lower.includes('\\test\\') || lower.includes('/test/');
}

function analyzeTsAst(filePath: string, text: string, deps: Set<string>, signals: DefectSignals): { routes: number; dbModels: number } {
  const kind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ES2022, true, kind);
  let routes = 0;
  let dbModels = 0;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (!mod.startsWith('.') && !mod.startsWith('node:')) deps.add(mod.split('/')[0] ?? mod);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      signals.silent_exception_swallows += 1;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text.toLowerCase();
      if (['get', 'post', 'put', 'delete', 'patch'].includes(method)) {
        const obj = node.expression.expression.getText(sf).toLowerCase();
        if (obj.includes('app') || obj.includes('router') || obj.includes('server')) routes += 1;
      }
      if (method === 'model' || method === 'definetable') dbModels += 1;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'parseFloat') {
      const parentText = node.parent?.getText(sf).toLowerCase() ?? '';
      if (parentText.includes('price') || parentText.includes('amount') || parentText.includes('cost') || parentText.includes('usd')) {
        signals.float_currency_drifts += 1;
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const varName = node.name.text.toLowerCase();
      const val = node.initializer.text;
      if ((varName.includes('apikey') || varName.includes('api_key') || varName.includes('secret')) && val.length >= 16 && !val.includes('test')) {
        signals.hardcoded_secrets += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { routes, dbModels };
}

export function scanTopology(rootDir: string, repoName?: string): RepoTopology {
  const absRoot = resolve(rootDir);
  const files = walkFiles(absRoot);
  const deps = new Set<string>();
  const signals: DefectSignals = { silent_exception_swallows: 0, float_currency_drifts: 0, hardcoded_secrets: 0 };
  const alerts: LicenseAlert[] = [];

  let prodLoc = 0;
  let routes = 0;
  let uiScreens = 0;
  let dbModels = 0;
  let batchJobs = 0;
  let hasMutation = false;
  let hasE2e = false;

  for (const f of files) {
    const ext = extname(f).toLowerCase();
    const base = basename(f).toLowerCase();
    if (base.includes('stryker') || base.includes('mutation')) hasMutation = true;
    if (base.includes('journey') || base.includes('playwright') || base.includes('livewalk')) hasE2e = true;
    if (isTestFile(f)) continue;

    if (ext === '.html' || ext === '.tsx' || ext === '.jsx') uiScreens += 1;
    if (base.includes('cron') || base.includes('batch') || base.includes('worker') || f.includes('workflows')) batchJobs += 1;

    if (CODE_EXTS.has(ext)) {
      const text = readFileSync(f, 'utf8');
      prodLoc += text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
      const res = analyzeTsAst(f, text, deps, signals);
      routes += res.routes;
      dbModels += res.dbModels;
    }
  }

  return {
    repo_name: repoName ?? basename(absRoot),
    prod_loc: prodLoc,
    routes,
    ui_screens: uiScreens,
    db_models: dbModels,
    batch_jobs: batchJobs,
    external_dependencies: [...deps].sort(),
    defect_signals: signals,
    inbound_license_alerts: alerts,
    has_mutation_testing: hasMutation,
    has_e2e_journeys: hasE2e,
  };
}

if (process.argv[1]?.endsWith('topology-scan.ts')) {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const root = getArg('--root') ?? '.';
  const name = getArg('--name');
  const out = getArg('--out');
  const topo = scanTopology(root, name);
  const json = JSON.stringify(topo, null, 2) + '\n';
  if (out) writeFileSync(out, json, 'utf8');
  else process.stdout.write(json);
}
