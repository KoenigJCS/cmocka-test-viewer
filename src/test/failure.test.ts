import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { execute, relocateTestItem, reportOutput } from '../extension';

suite('CMocka failure locations', () => {
	test('attaches failures to the assertion in its source file', async function () {
		if (process.platform === 'win32') { this.skip(); }
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-failure-test-'));
		const controller = vscode.tests.createTestController('failure-test', 'Failure test');
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const executable = path.join(directory, 'test');
			const source = path.join(directory, 'source.c');
			const registration = path.join(directory, 'main.c');
			const output = `[ RUN      ] example\n[  ERROR   ] --- 1 != 2\n[   LINE   ] --- ${source}:12: error: Failure!\n[  FAILED  ] example\n`;
			await fs.writeFile(source, `${'\n'.repeat(11)}    assert_int_equal(expected, actual);\n`);
			await fs.writeFile(executable, `#!/bin/sh\nprintf '%s' '${output}'\nexit 1\n`, { mode: 0o700 });
			const suite = controller.createTestItem('suite', 'suite');
			const item = controller.createTestItem('example', 'example', vscode.Uri.file(registration));
			item.range = new vscode.Range(4, 0, 4, 0);
			suite.children.add(item);
			controller.items.add(suite);
			const original = new vscode.Location(vscode.Uri.file(registration), item.range);
			const relocate = (test: vscode.TestItem, location?: vscode.Location) => relocateTestItem(controller, test, location ?? original);
			const run = controller.createTestRun(new vscode.TestRunRequest([item]));
			const diagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
			try {
				await execute(executable, [item], undefined, run, cancellation.token, diagnostics, undefined, relocate);
			} finally {
				run.end();
			}
			const entries = diagnostics.get(item.id);
			assert.strictEqual(entries?.length, 1);
			assert.strictEqual(entries[0].uri.fsPath, source);
			assert.strictEqual(entries[0].diagnostic.range.start.line, 11);
			assert.strictEqual(entries[0].diagnostic.message, 'example failed: 1 != 2\nAssertion: assert_int_equal(expected, actual);');
			const failed = suite.children.get(item.id);
			assert.ok(failed);
			assert.strictEqual(failed.uri?.fsPath, source);
			assert.strictEqual(failed.range?.start.line, 11);

			await fs.writeFile(executable, `#!/bin/sh\nprintf '[ RUN      ] example\\n[       OK ] example\\n'\n`, { mode: 0o700 });
			const rerun = controller.createTestRun(new vscode.TestRunRequest([failed]));
			try {
				await execute(executable, [failed], undefined, rerun, cancellation.token, diagnostics, undefined, relocate);
			} finally {
				rerun.end();
			}
			const passed = suite.children.get(item.id);
			assert.strictEqual(passed?.uri?.fsPath, registration);
			assert.strictEqual(passed?.range?.start.line, 4);
		} finally {
			cancellation.dispose();
			controller.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test('preserves completed passes when a later test aborts', async () => {
		const controller = vscode.tests.createTestController('crash-test', 'Crash test');
		try {
			const first = controller.createTestItem('first', 'first');
			const second = controller.createTestItem('second', 'second');
			const states = new Map<string, string>();
			const run = {
				appendOutput: () => {},
				passed: (item: vscode.TestItem) => { states.set(item.id, 'passed'); },
				failed: (item: vscode.TestItem) => { states.set(item.id, 'failed'); },
				skipped: (item: vscode.TestItem) => { states.set(item.id, 'skipped'); },
				errored: (item: vscode.TestItem) => { states.set(item.id, 'errored'); }
			};
			await reportOutput('/build/test', [first, second], run, new Map(), {
				text: '[ RUN      ] first\noutput[       OK ] first\n[ RUN      ] second\nstack smashing detected\n',
				exitCode: 2, signal: null
			}, undefined, 'CMake build');
			assert.deepStrictEqual([...states], [['first', 'passed'], ['second', 'errored']]);

			states.clear();
			await reportOutput('/build/test', [first], run, new Map(), {
				text: '[ RUN      ] first\n[       OK ] first\nGroup teardown failed\n',
				exitCode: 1, signal: null
			});
			assert.strictEqual(states.get('first'), 'errored');
		} finally {
			controller.dispose();
		}
	});

	test('translates Cygwin assertion locations on Windows', async function () {
		if (process.platform !== 'win32') { this.skip(); }
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-cygwin-failure-'));
		const controller = vscode.tests.createTestController('cygwin-failure-test', 'Cygwin failure test');
		try {
			const source = path.join(directory, 'home', 'source.c');
			await fs.mkdir(path.dirname(source), { recursive: true });
			await fs.writeFile(source, 'assert_true(0);\n');
			const item = controller.createTestItem('example', 'example');
			const diagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
			const run = controller.createTestRun(new vscode.TestRunRequest([item]));
			try {
				await reportOutput(path.join(directory, 'test.exe'), [item], run, diagnostics, {
					text: '[ RUN      ] example\n[  ERROR   ] --- failed\n[   LINE   ] --- /home/source.c:1: error: Failure!\n[  FAILED  ] example\n',
					exitCode: 1, signal: null
				}, undefined, 'CMocka', directory);
			} finally { run.end(); }
			assert.strictEqual(diagnostics.get(item.id)?.[0].uri.fsPath.toLowerCase(), source.toLowerCase());
			assert.match(diagnostics.get(item.id)?.[0].diagnostic.message ?? '', /assert_true\(0\)/);
		} finally {
			controller.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test('reports an unselected post-build failure instead of passing the selection', async () => {
		const controller = vscode.tests.createTestController('unselected-build-failure', 'Build failure test');
		try {
			const item = controller.createTestItem('good', 'good');
			let state = '';
			const run = {
				appendOutput: () => {},
				passed: () => { state = 'passed'; },
				failed: () => { state = 'failed'; },
				skipped: () => { state = 'skipped'; },
				errored: () => { state = 'errored'; }
			};
			await reportOutput('test', [item], run, new Map(), {
				text: '[ RUN      ] broken\n[  FAILED  ] broken\n[ RUN      ] good\n[       OK ] good\n',
				exitCode: 1, signal: null
			}, undefined, 'CMake build');
			assert.strictEqual(state, 'errored');
		} finally { controller.dispose(); }
	});
});
