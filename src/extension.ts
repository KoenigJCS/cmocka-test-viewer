import * as vscode from 'vscode';
import * as path from 'path';
import { spawn } from 'child_process';
import { discoverCases, executableForEntry, parseTestRun, CompileEntry, TestCase } from './parsing';
import { CoverageRun } from './coverage';
import { toHostPath, toolEnvironment } from './cygwin';

interface Suite {
	items: vscode.TestItem[];
	target?: BuildTarget;
	registrations: Map<string, vscode.Location>;
	tools: ToolPaths;
}

interface BuildTarget {
	executable: string;
	buildDirectory: string;
}

interface ToolPaths {
	cmake: string;
	gcov: string;
	cygwinRoot?: string;
}

export function sourceKey(file: string): string {
	const resolved = path.resolve(file);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

interface WorkspaceSettings {
	buildDirectories: string[];
	sourceInclude: string;
	sourceExclude: string;
	hiddenFolders?: RegExp;
	hiddenFiles?: RegExp;
	tools: ToolPaths;
}

export async function findSourceFiles(folder: vscode.WorkspaceFolder, include: string, exclude: string): Promise<vscode.Uri[]> {
	const exclusion = exclude ? new vscode.RelativePattern(folder, exclude) : null;
	return vscode.workspace.findFiles(new vscode.RelativePattern(folder, include), exclusion);
}

export function suiteParent(controller: vscode.TestController, folder: vscode.WorkspaceFolder, file: vscode.Uri, hiddenFolders?: RegExp): vscode.TestItem {
	const rootId = `workspace:${folder.uri.toString()}`;
	let root = controller.items.get(rootId);
	if (!root) {
		root = controller.createTestItem(rootId, folder.name, folder.uri);
		controller.items.add(root);
	}
	let parent: vscode.TestItem = root;
	const relative = path.relative(folder.uri.fsPath, path.dirname(file.fsPath));
	if (relative) {
		let directory = folder.uri.fsPath;
		for (const segment of relative.split(path.sep)) {
			directory = path.join(directory, segment);
			const relativeDirectory = path.relative(folder.uri.fsPath, directory).split(path.sep).join('/');
			if (hiddenFolders?.test(relativeDirectory)) { continue; }
			const uri = vscode.Uri.file(directory);
			const id = `${rootId}:directory:${uri.toString()}`;
			let child: vscode.TestItem | undefined = parent.children.get(id);
			if (!child) {
				child = controller.createTestItem(id, segment, uri);
				parent.children.add(child);
			}
			parent = child;
		}
	}
	return parent;
}

export function addSuite(
	controller: vscode.TestController,
	folder: vscode.WorkspaceFolder,
	file: vscode.Uri,
	cases: TestCase[],
	candidates: BuildTarget[],
	hiddenFolders?: RegExp,
	hiddenFiles?: RegExp,
	tools: ToolPaths = { cmake: 'cmake', gcov: 'gcov' }
): Suite {
	const parent = suiteParent(controller, folder, file, hiddenFolders);
	const suiteId = `workspace:${folder.uri.toString()}:suite:${file.toString()}`;
	const relativeFile = path.relative(folder.uri.fsPath, file.fsPath).split(path.sep).join('/');
	const hideFile = hiddenFiles?.test(relativeFile);
	const suite = hideFile ? undefined : controller.createTestItem(suiteId, path.basename(file.fsPath), file);
	if (suite) {
		suite.description = candidates.length === 1 ? path.basename(candidates[0].executable) : candidates.length ? 'Multiple build targets' : 'No build target';
		parent.children.add(suite);
	}
	const items = cases.map(test => {
		const item = controller.createTestItem(`${suiteId}#${test.name}`, test.name, file);
		item.range = new vscode.Range(test.line, 0, test.line, 0);
		(suite ?? parent).children.add(item);
		return item;
	});
	const registrations = new Map(items.map(item => [item.id, new vscode.Location(file, item.range!)]));
	return { items, target: candidates.length === 1 ? candidates[0] : undefined, registrations, tools };
}

export function relocateTestItem(controller: vscode.TestController, item: vscode.TestItem, location: vscode.Location): vscode.TestItem {
	const parent = item.parent;
	if (!parent) { return item; }
	if (item.uri?.toString() === location.uri.toString()) {
		item.range = location.range;
		return item;
	}
	const replacement = controller.createTestItem(item.id, item.label, location.uri);
	replacement.range = location.range;
	replacement.description = item.description;
	replacement.sortText = item.sortText;
	replacement.tags = item.tags;
	replacement.error = item.error;
	replacement.canResolveChildren = item.canResolveChildren;
	parent.children.add(replacement);
	return replacement;
}

export function isSelected(item: vscode.TestItem, included: ReadonlySet<string> | undefined, excluded: ReadonlySet<string>): boolean {
	let isIncluded = !included;
	for (let current: vscode.TestItem | undefined = item; current; current = current.parent) {
		if (excluded.has(current.id)) { return false; }
		if (included?.has(current.id)) { isIncluded = true; }
	}
	return isIncluded;
}

export function activate(context: vscode.ExtensionContext) {
	const controller = vscode.tests.createTestController('cmocka', 'CMocka');
	const suites = new Map<string, Suite>();
	const output = vscode.window.createOutputChannel('CMocka Test Viewer');
	const diagnostics = vscode.languages.createDiagnosticCollection('CMocka');
	const testDiagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
	const coverageDetails = new WeakMap<vscode.FileCoverage, vscode.FileCoverageDetail[]>();
	context.subscriptions.push(controller, output, diagnostics);

	function updateDiagnostics() {
		const byFile = new Map<string, { uri: vscode.Uri; entries: vscode.Diagnostic[] }>();
		for (const values of testDiagnostics.values()) {
			for (const value of values) {
				const key = value.uri.toString();
				const group = byFile.get(key) ?? { uri: value.uri, entries: [] };
				group.entries.push(value.diagnostic);
				byFile.set(key, group);
			}
		}
		diagnostics.clear();
		for (const group of byFile.values()) { diagnostics.set(group.uri, group.entries); }
	}

	let refreshing: Promise<void> | undefined;
	function refresh(): Promise<void> {
		if (!refreshing) {
			refreshing = discover().finally(() => { refreshing = undefined; });
		}
		return refreshing;
	}

	async function discover() {
		const folders = (vscode.workspace.workspaceFolders ?? []).map(folder => {
			const config = vscode.workspace.getConfiguration('cmockaTestViewer', folder.uri);
			const parsePattern = (name: string): RegExp | undefined => {
				const value = config.get<string>(name, '');
				if (!value) { return undefined; }
				try {
					return new RegExp(value);
				} catch (error) {
					throw new Error(`Invalid cmockaTestViewer.${name} for ${folder.name}: ${String(error)}`);
				}
			};
			const cmake = config.get<string>('cmakePath', 'cmake');
			const gcov = config.get<string>('gcovPath', 'gcov');
			const sourceInclude = config.get<string>('sourceInclude', '**/*.{c,cc,cpp,cxx}');
			if (!cmake.trim() || !gcov.trim() || !sourceInclude.trim()) {
				throw new Error(`cmockaTestViewer.cmakePath, gcovPath and sourceInclude must not be empty for ${folder.name}.`);
			}
			const settings: WorkspaceSettings = {
				buildDirectories: config.get<string[]>('buildDirectories', ['build']),
				sourceInclude,
				sourceExclude: config.get<string>('sourceExclude', '**/{build,build_*,node_modules,.git}/**'),
				hiddenFolders: parsePattern('tree_folder_hidden'),
				hiddenFiles: parsePattern('tree_file_hidden'),
				tools: { cmake, gcov, cygwinRoot: process.platform === 'win32' ? config.get<string>('cygwinRoot', '') : undefined }
			};
			return { folder, settings };
		});
		controller.items.replace([]);
		suites.clear();
		testDiagnostics.clear();
		diagnostics.clear();
		for (const { folder, settings } of folders) {
			const binaries = new Map<string, Map<string, BuildTarget>>();
			for (const dir of settings.buildDirectories) {
				const database = vscode.Uri.file(path.resolve(folder.uri.fsPath, dir, 'compile_commands.json'));
				try {
					const entries: CompileEntry[] = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(database)).toString('utf8'));
					if (!Array.isArray(entries)) { throw new Error('Expected an array'); }
					for (const raw of entries) {
						if (!raw || typeof raw.directory !== 'string' || typeof raw.file !== 'string') { continue; }
						const entry = { ...raw, directory: toHostPath(raw.directory, settings.tools.cygwinRoot), file: toHostPath(raw.file, settings.tools.cygwinRoot) };
						const executable = executableForEntry(entry, path.dirname(database.fsPath));
						if (!executable) { continue; }
						const source = sourceKey(path.resolve(entry.directory, entry.file));
						const candidates = binaries.get(source) ?? new Map<string, BuildTarget>();
						candidates.set(executable, { executable, buildDirectory: path.dirname(database.fsPath) });
						binaries.set(source, candidates);
					}
				} catch (error) {
					output.appendLine(`Cannot read ${database.fsPath}: ${String(error)}`);
				}
			}
			const files = await findSourceFiles(folder, settings.sourceInclude, settings.sourceExclude);
			for (const file of files) {
				if (vscode.workspace.getWorkspaceFolder(file)?.uri.toString() !== folder.uri.toString()) { continue; }
				try {
					const text = Buffer.from(await vscode.workspace.fs.readFile(file)).toString('utf8');
					const cases = discoverCases(text);
					if (!cases.length) { continue; }
					const targets = binaries.get(sourceKey(file.fsPath)) ?? new Map<string, BuildTarget>();
					const candidates = [...targets.values()];
					const suiteId = `workspace:${folder.uri.toString()}:suite:${file.toString()}`;
					const suite = addSuite(controller, folder, file, cases, candidates, settings.hiddenFolders, settings.hiddenFiles, settings.tools);
					suites.set(suiteId, suite);
				} catch (error) {
					output.appendLine(`Cannot discover tests in ${file.fsPath}: ${String(error)}`);
				}
			}
		}
	}

	controller.refreshHandler = refresh;
	controller.resolveHandler = async item => { if (!item && controller.items.size === 0) { await refresh(); } };
	context.subscriptions.push(vscode.commands.registerCommand('cmockaTestViewer.refresh', refresh));
	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
		if (!event.affectsConfiguration('cmockaTestViewer')) { return; }
		const pending = refreshing;
		void (pending ? pending.then(refresh, refresh) : refresh()).catch(error => {
			output.appendLine(`Discovery failed: ${String(error)}`);
			void vscode.window.showErrorMessage(`CMocka discovery failed: ${String(error)}`);
		});
	}));
	async function runTests(request: vscode.TestRunRequest, token: vscode.CancellationToken, collectCoverage: boolean, build: boolean) {
		const run = controller.createTestRun(request);
		let coverage: CoverageRun | undefined;
		try {
			if (!vscode.workspace.isTrusted) {
				void vscode.window.showErrorMessage('Trust this workspace before running CMocka tests.');
				return;
			}
			if (collectCoverage) { coverage = await CoverageRun.create(); }
			const excluded = new Set((request.exclude ?? []).map(item => item.id));
			const included = request.include ? new Set(request.include.map(item => item.id)) : undefined;
			for (const suite of suites.values()) {
				if (token.isCancellationRequested) { break; }
				const selected: vscode.TestItem[] = [];
				suite.items.forEach(item => {
					if (isSelected(item, included, excluded)) { selected.push(item); }
				});
				if (!selected.length) { continue; }
				const relocate = (item: vscode.TestItem, location?: vscode.Location): vscode.TestItem => {
					const target = location ?? suite.registrations.get(item.id);
					if (!target) { return item; }
					const replacement = relocateTestItem(controller, item, target);
					const index = suite.items.findIndex(candidate => candidate.id === item.id);
					if (index >= 0) { suite.items[index] = replacement; }
					return replacement;
				};
				for (const item of selected) { testDiagnostics.delete(item.id); }
				updateDiagnostics();
				for (const item of selected) { run.enqueued(item); }
				if (!suite.target) {
					for (const item of selected) {
						run.errored(relocate(item), new vscode.TestMessage('No unique executable found. Configure a build directory with a CMake compile_commands.json and build the test target.'));
					}
					continue;
				}
				const allSelected = selected.length === suite.items.length;
				const groups = allSelected ? [selected] : selected.map(item => [item]);
				for (const group of groups) {
					if (token.isCancellationRequested) { break; }
					for (const item of group) { run.started(item); }
					const filter = group.length === 1 ? group[0].label : undefined;
					if (build) {
						await buildAndExecute(suite.target.executable, suite.target.buildDirectory, group, filter, run, token, testDiagnostics, relocate, suite.tools.cmake, suite.tools.cygwinRoot);
						updateDiagnostics();
						continue;
					}
					const coverageEnv = coverage ? await coverage.environment(suite.tools.gcov) : undefined;
					await execute(suite.target.executable, group, filter, run, token, testDiagnostics, coverageEnv, relocate, suite.tools.cygwinRoot);
					updateDiagnostics();
				}
			}
			if (coverage && !token.isCancellationRequested) {
				await coverage.collect(run, coverageDetails, token);
			}
		} catch (error) {
			const message = `CMocka ${collectCoverage ? 'coverage' : 'run'} failed: ${String(error)}`;
			output.appendLine(message);
			run.appendOutput(`${message}\r\n`);
			void vscode.window.showErrorMessage(message);
		} finally {
			if (coverage) {
				try { await coverage.dispose(); }
				catch (error) { output.appendLine(`Could not remove temporary coverage data: ${String(error)}`); }
			}
			run.end();
		}
	}
	controller.createRunProfile('Build and Run', vscode.TestRunProfileKind.Run, (request, token) => runTests(request, token, false, true), true);
	controller.createRunProfile('Run without building', vscode.TestRunProfileKind.Run, (request, token) => runTests(request, token, false, false));
	const coverageProfile = controller.createRunProfile('Coverage (gcov)', vscode.TestRunProfileKind.Coverage, (request, token) => runTests(request, token, true, false), true);
	coverageProfile.loadDetailedCoverage = async (_run, file) => coverageDetails.get(file) ?? [];
	void refresh().catch(error => {
		output.appendLine(`Discovery failed: ${String(error)}`);
		void vscode.window.showErrorMessage(`CMocka discovery failed: ${String(error)}`);
	});
}

type RunReporter = Pick<vscode.TestRun, 'appendOutput' | 'passed' | 'failed' | 'skipped' | 'errored'>;
type TestDiagnostics = Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>;
type Relocate = (item: vscode.TestItem, location?: vscode.Location) => vscode.TestItem;

export async function buildAndExecute(executable: string, buildDirectory: string, items: vscode.TestItem[], filter: string | undefined, run: RunReporter, token: vscode.CancellationToken, testDiagnostics: TestDiagnostics, relocate?: Relocate, cmake = 'cmake', cygwinRoot?: string): Promise<void> {
	const env: NodeJS.ProcessEnv = { ...toolEnvironment(cygwinRoot), CMOCKA_MESSAGE_OUTPUT: 'STDOUT' };
	delete env.CMOCKA_TEST_FILTER;
	delete env.CMOCKA_SKIP_FILTER;
	const target = path.basename(executable, process.platform === 'win32' ? '.exe' : '');
	const result = await runProcess(cmake, ['--build', '.', '--target', target, '--parallel', '1'], buildDirectory, env, token);
	if (result.text) { run.appendOutput(result.text.replace(/\r?\n/g, '\r\n')); }
	if (token.isCancellationRequested) {
		for (const item of items) { run.skipped(item); }
		return;
	}
	const parsed = parseTestRun(result.text).results;
	if (result.failure || result.exitCode !== 0 || result.signal || items.every(item => parsed.has(item.label))) {
		await reportOutput(executable, items, run, testDiagnostics, result, relocate, 'CMake build', cygwinRoot);
		return;
	}
	await execute(executable, items, filter, run, token, testDiagnostics, undefined, relocate, cygwinRoot);
}

export async function execute(executable: string, items: vscode.TestItem[], filter: string | undefined, run: RunReporter, token: vscode.CancellationToken, testDiagnostics: TestDiagnostics, coverageEnv?: NodeJS.ProcessEnv, relocate?: Relocate, cygwinRoot?: string): Promise<void> {
	const env: NodeJS.ProcessEnv = { ...toolEnvironment(cygwinRoot), ...coverageEnv, CMOCKA_MESSAGE_OUTPUT: 'STDOUT' };
	delete env.CMOCKA_TEST_FILTER;
	delete env.CMOCKA_SKIP_FILTER;
	if (filter) { env.CMOCKA_TEST_FILTER = filter; }
	const result = await runProcess(executable, [], path.dirname(executable), env, token);
	if (result.text) { run.appendOutput(result.text.replace(/\r?\n/g, '\r\n')); }
	if (token.isCancellationRequested) {
		for (const item of items) { run.skipped(item); }
		return;
	}
	await reportOutput(executable, items, run, testDiagnostics, result, relocate, 'CMocka', cygwinRoot);
}

interface ProcessResult {
	text: string;
	failure?: string;
	exitCode: number | null;
	signal: NodeJS.Signals | null;
}

export async function runProcess(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, token: vscode.CancellationToken): Promise<ProcessResult> {
	let text = '';
	let failure: string | undefined;
	let exitCode: number | null = null;
	let signal: NodeJS.Signals | null = null;
	try {
		const child = spawn(command, args, { cwd, env });
		const cancellation = token.onCancellationRequested(() => child.kill());
		try {
			await new Promise<void>((resolve, reject) => {
				child.stdout.on('data', chunk => { text += chunk.toString(); });
				child.stderr.on('data', chunk => { text += chunk.toString(); });
				child.on('error', reject);
				child.on('close', (code, exitSignal) => { exitCode = code; signal = exitSignal; resolve(); });
			});
		} finally {
			cancellation.dispose();
		}
	} catch (error) {
		failure = `Could not run ${command}: ${String(error)}`;
	}
	return { text, failure, exitCode, signal };
}

export async function reportOutput(executable: string, items: vscode.TestItem[], run: RunReporter, testDiagnostics: TestDiagnostics, processResult: ProcessResult, relocate?: Relocate, operation = 'CMocka', cygwinRoot?: string): Promise<void> {
	const { text, failure, exitCode, signal } = processResult;
	const { results, incompleteTest } = parseTestRun(text);
	const hasFailure = [...results.values()].some(result => result.status === 'failed');
	const selected = new Set(items.map(item => item.label));
	const otherBuildFailure = operation === 'CMake build' && exitCode !== 0 &&
		[...results].some(([name, result]) => !selected.has(name) && result.status === 'failed');
	for (const item of items) {
		const result = results.get(item.label);
		if (failure) { run.errored(relocate?.(item) ?? item, new vscode.TestMessage(failure)); }
		else if (result?.status === 'failed') {
			const locations = result.failures;
			const messages = await Promise.all(locations.map(async location => {
				const uri = vscode.Uri.file(path.resolve(path.dirname(executable), toHostPath(location.file, cygwinRoot)));
				const position = new vscode.Position(location.line - 1, 0);
				let range = new vscode.Range(position, new vscode.Position(location.line - 1, 1));
				let assertion = '';
				try {
					const document = await vscode.workspace.openTextDocument(uri);
					if (position.line < document.lineCount) {
						const line = document.lineAt(position.line);
						assertion = line.text.trim();
						range = line.range;
					}
				} catch (error) {
					run.appendOutput(`Unable to read assertion source ${uri.fsPath}: ${String(error)}\r\n`);
				}
				const description = `${item.label} failed: ${location.message}${assertion ? `\nAssertion: ${assertion}` : ''}`;
				const message = new vscode.TestMessage(description);
				message.location = new vscode.Location(uri, range);
				const diagnostic = new vscode.Diagnostic(range, description, vscode.DiagnosticSeverity.Error);
				diagnostic.source = 'CMocka';
				return { uri, diagnostic, message };
			}));
			testDiagnostics.set(item.id, messages.map(({ uri, diagnostic }) => ({ uri, diagnostic })));
			const target = relocate?.(item, messages[0]?.message.location) ?? item;
			run.failed(target, messages.length ? messages.map(value => value.message) : new vscode.TestMessage(text || 'CMocka reported a failure.'));
		}
		else if (result?.status === 'skipped') { run.skipped(relocate?.(item) ?? item); }
		else if (otherBuildFailure) { run.errored(relocate?.(item) ?? item, new vscode.TestMessage(`CMake post-build tests failed outside the selection.\n${text}`)); }
		else if (result?.status === 'passed' && ((!signal && (exitCode === 0 || hasFailure)) || !!incompleteTest)) { run.passed(relocate?.(item) ?? item); }
		else { run.errored(relocate?.(item) ?? item, new vscode.TestMessage(`${operation} did not complete successfully (exit ${exitCode}, signal ${signal}).\n${text}`)); }
	}
}
