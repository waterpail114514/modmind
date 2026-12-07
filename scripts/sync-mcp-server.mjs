import { promises as fs } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.join(root, 'src/main/externalAgents.ts')
const sourceText = await fs.readFile(sourcePath, 'utf8')
const source = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true)
let declaration
for (const statement of source.statements) {
  if (!ts.isVariableStatement(statement)) continue
  declaration = statement.declarationList.declarations.find(item => item.name.getText(source) === 'MCP_SERVER_SOURCE') ?? declaration
}
if (!declaration?.initializer) throw new Error('Embedded MCP source was not found')
const entry = `import { MCP_TOOL_ROUTES } from './mcpToolRegistry';
import { INSPIRATION_SUBMISSION_SCHEMA } from '../shared/inspirationSubmission';
import { INSPIRATION_REVIEW_INPUT_SCHEMA } from '../shared/inspirationFeatures';
import { GAME_TEST_SCHEMAS, GAME_TEST_DESCRIPTIONS } from '../shared/gameControl';
import { SERVER_SCENARIO_SCHEMA } from '../shared/serverScenario';
import { PROVIDER_ACCOUNT_PATTERN } from '../shared/providerAccounts';
import { MAX_SPECIALIST_FILES } from '../shared/smartWorkflow';
import { imageGenerationInputSchema, perfectPixelInputSchema } from '../shared/imageStudioRequest';
export default ${declaration.initializer.getText(source)};`
const compiled = await build({ stdin: { contents: entry, resolveDir: path.dirname(sourcePath), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' })
const embedded = (await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)).default
const configLine = "const configPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bridge.json');"
const entryGuard = 'if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {'
const dispatchLine = 'reply = await dispatchProject(request, config);'
for (const marker of [configLine, entryGuard, dispatchLine]) {
  if (embedded.split(marker).length !== 2) throw new Error('Update the standalone MCP launcher for the changed embedded entry: ' + marker)
}
const applicationLauncher = `import os from 'node:os';
import { pathToFileURL } from 'node:url';

function installedApplicationConfig() {
  const flag = process.argv.indexOf('--app-config');
  if (flag >= 0 && !process.argv[flag + 1]) throw new Error('--app-config requires the path copied from ModMind Settings');
  if (flag >= 0 || process.env.MODMIND_APP_CONFIG) return path.resolve(flag >= 0 ? process.argv[flag + 1] : process.env.MODMIND_APP_CONFIG);
  if (process.env.MODMIND_BRIDGE_CONFIG || fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'bridge.json'))) return null;
  const base = process.platform === 'win32' ? process.env.APPDATA : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const entries = base ? ['ModMind','modmind'].map(dir => path.join(base, dir, 'external-mcp', 'mcp-config.json')) : [];
  const found = entries.find(file => fs.existsSync(file));
  if (!found) throw new Error('Open ModMind Settings → Integrations, enable External MCP, then pass --app-config with the displayed configuration path.');
  return found;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const applicationConfig = isEntry && installedApplicationConfig();
if (applicationConfig) {
  const appScript = path.join(path.dirname(applicationConfig), 'app-server.mjs');
  const config = JSON.parse(fs.readFileSync(applicationConfig, 'utf8')).mcpServers?.modmind;
  if (path.basename(applicationConfig) !== 'mcp-config.json' || config?.args?.length !== 1 || path.resolve(config.args[0]) !== appScript) throw new Error('Select the application-wide mcp-config.json from ModMind Settings.');
  await import(pathToFileURL(appScript).href);
} else if (isEntry) {`
const generated = '#!/usr/bin/env node\n// Generated from ModMind externalAgents.ts.\n' + embedded
  .replace(entryGuard, applicationLauncher)
  .replace(configLine, "const configPath = process.env.MODMIND_BRIDGE_CONFIG || path.join(path.dirname(fileURLToPath(import.meta.url)), 'bridge.json');")
  .replace(dispatchLine, 'config.legacyPluginDiscovery = config.hasPluginTools === undefined; ' + dispatchLine)
const target = path.join(root, 'modmind-mcp-open-source/src/mcp-server.mjs')
if (process.argv.includes('--write')) {
  await fs.writeFile(target, generated, 'utf8')
  console.log(`Updated ${pathToFileURL(target).pathname}`)
} else if ((await fs.readFile(target, 'utf8')).replaceAll('\r\n', '\n') !== generated.replaceAll('\r\n', '\n')) {
  throw new Error('Standalone MCP differs from the embedded transport. Run npm run sync:mcp, review the change, and test both transports.')
} else console.log('Standalone MCP matches the embedded transport')
