import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';
import { toHostPath, toolEnvironment } from '../cygwin';
import { buildAndExecute, execute, sourceKey } from '../extension';
import { CompileEntry, executableForEntry, parseTestOutput } from '../parsing';

suite('Cygwin build integration', () => {
	test('discovers, builds, filters and locates assertions with Cygwin off PATH', async function () {
		const root = process.env.CMOCKA_CYGWIN_TEST_ROOT;
		if (process.platform !== 'win32' || !root) { this.skip(); return; }
		this.timeout(60000);
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-cygwin-build-'));
		const controller = vscode.tests.createTestController('cygwin-build-test', 'Cygwin build test');
		const token = new vscode.CancellationTokenSource();
		const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
		const originalPath = process.env[pathKey];
		try {
			process.env[pathKey] = (originalPath ?? '').split(';').filter(part => !part.toLowerCase().startsWith(root.toLowerCase())).join(';');
			const env = toolEnvironment(root);
			const cygpath = path.join(root, 'bin', 'cygpath.exe');
			const toCygwin = (file: string) => execFileSync(cygpath, ['-u', file], { env, encoding: 'utf8' }).trim();
			const source = path.join(directory, 'main.c');
			const build = path.join(directory, 'build');
			const sourceText = `#include <stdarg.h>
#include <stddef.h>
#include <setjmp.h>
#include <cmocka.h>
static void first(void **state) { (void)state; assert_true(1); }
static void second(void **state) { (void)state; assert_true(1); }
int main(void) {
 const struct CMUnitTest tests[] = { cmocka_unit_test(first), cmocka_unit_test(second) };
 return cmocka_run_group_tests(tests, NULL, NULL);
}
`;
			await fs.writeFile(source, sourceText);
			await fs.writeFile(path.join(directory, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.16)
project(test C)
add_executable(test main.c)
target_link_libraries(test cmocka)
add_custom_command(TARGET test POST_BUILD COMMAND test)
`);
			execFileSync(path.join(root, 'bin', 'cmake.exe'), [
				'-S', toCygwin(directory), '-B', toCygwin(build), '-G', 'Unix Makefiles', '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON'
			], { env });
			const entries: CompileEntry[] = JSON.parse(await fs.readFile(path.join(build, 'compile_commands.json'), 'utf8'));
			const raw = entries[0];
			const entry = { ...raw, directory: toHostPath(raw.directory, root), file: toHostPath(raw.file, root) };
			assert.strictEqual(sourceKey(path.resolve(entry.directory, entry.file)), sourceKey(source));
			const executable = executableForEntry(entry, build);
			assert.ok(executable);
			assert.strictEqual(sourceKey(executable), sourceKey(path.join(build, 'test.exe')));

			const first = controller.createTestItem('first', 'first');
			const second = controller.createTestItem('second', 'second');
			const states = new Map<string, string>();
			let output = '';
			const run = {
				appendOutput: (text: string) => { output += text; },
				passed: (item: vscode.TestItem) => { states.set(item.id, 'passed'); },
				failed: (item: vscode.TestItem) => { states.set(item.id, 'failed'); },
				skipped: (item: vscode.TestItem) => { states.set(item.id, 'skipped'); },
				errored: (item: vscode.TestItem) => { states.set(item.id, 'errored'); }
			};
			const diagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
			await buildAndExecute(executable, build, [first, second], undefined, run, token.token, diagnostics, undefined, 'cmake', root);
			assert.strictEqual(states.get('first'), 'passed');
			assert.strictEqual(states.get('second'), 'passed');
			output = '';
			await execute(executable, [second], 'second', run, token.token, diagnostics, undefined, undefined, root);
			assert.strictEqual(states.get('second'), 'passed');
			assert.strictEqual(parseTestOutput(output).has('first'), false);

			await fs.writeFile(source, sourceText.replace('assert_true(1)', 'assert_true(0)'));
			await buildAndExecute(executable, build, [first], 'first', run, token.token, diagnostics, undefined, 'cmake', root);
			assert.strictEqual(states.get('first'), 'failed');
			assert.strictEqual(sourceKey(diagnostics.get('first')![0].uri.fsPath), sourceKey(source));
			assert.match(diagnostics.get('first')![0].diagnostic.message, /assert_true\(0\)/);
		} finally {
			if (originalPath === undefined) { delete process.env[pathKey]; }
			else { process.env[pathKey] = originalPath; }
			token.dispose();
			controller.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
