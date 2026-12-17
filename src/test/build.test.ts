import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';
import { buildAndExecute, reportOutput, runProcess, relocateTestItem } from '../extension';
import { parseTestOutput } from '../parsing';

suite('CMake post-build failures', () => {
	test('captures multiple real assertion failures even when Make removes the executable', async function () {
		if (process.platform !== 'linux') { this.skip(); }
		this.timeout(30000);
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-build-test-'));
		const controller = vscode.tests.createTestController('cmocka-build-test', 'Build test');
		const token = new vscode.CancellationTokenSource();
		try {
			const source = path.join(directory, 'main.c');
			const build = path.join(directory, 'build');
			await fs.writeFile(source, `#include <stdarg.h>
#include <stddef.h>
#include <setjmp.h>
#include <cmocka.h>
static void first(void **state) { (void)state; assert_int_equal(1, 2); }
static void second(void **state) { (void)state; assert_true(0); }
int main(void) {
 const struct CMUnitTest tests[] = { cmocka_unit_test(first), cmocka_unit_test(second) };
 return cmocka_run_group_tests(tests, NULL, NULL);
}
`);
			await fs.writeFile(path.join(directory, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.16)
project(test C)
add_executable(test main.c)
target_link_libraries(test cmocka)
add_custom_command(TARGET test POST_BUILD COMMAND test)
`);
			execFileSync('cmake', ['-S', directory, '-B', build, '-G', 'Unix Makefiles']);
			const env: NodeJS.ProcessEnv = { ...process.env, CMOCKA_MESSAGE_OUTPUT: 'STDOUT' };
			delete env.CMOCKA_TEST_FILTER;
			delete env.CMOCKA_SKIP_FILTER;
			const result = await runProcess('cmake', ['--build', build, '--target', 'test', '--parallel', '1'], build, env, token.token);
			assert.notStrictEqual(result.exitCode, 0);
			const parsed = parseTestOutput(result.text);
			assert.ok(parsed.get('first')?.failures.length, result.text);
			assert.strictEqual(parsed.get('first')?.failures[0].line, 5);
			assert.strictEqual(parsed.get('second')?.failures[0].line, 6);
			await assert.rejects(fs.access(path.join(build, 'test')));

			const parent = controller.createTestItem('suite', 'suite');
			const first = controller.createTestItem('first', 'first', vscode.Uri.file(source));
			const second = controller.createTestItem('second', 'second', vscode.Uri.file(source));
			controller.items.add(parent);
			parent.children.add(first);
			parent.children.add(second);
			const diagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
			const run = controller.createTestRun(new vscode.TestRunRequest([parent]));
			try {
				await reportOutput(path.join(build, 'test'), [first, second], run, diagnostics, result,
					(item, location) => location ? relocateTestItem(controller, item, location) : item);
			} finally { run.end(); }
			assert.strictEqual(diagnostics.get('first')?.[0].diagnostic.range.start.line, 4);
			assert.strictEqual(diagnostics.get('second')?.[0].diagnostic.range.start.line, 5);
			assert.strictEqual(parent.children.get('first')?.range?.start.line, 4);
			assert.match(diagnostics.get('second')?.[0].diagnostic.message ?? '', /assert_true\(0\)/);
		} finally {
			token.dispose();
			controller.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});

	test('does not filter post-build tests and filters an up-to-date executable', async function () {
		if (process.platform !== 'linux') { this.skip(); }
		this.timeout(30000);
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-filter-build-test-'));
		const controller = vscode.tests.createTestController('cmocka-filter-build-test', 'Filter build test');
		const token = new vscode.CancellationTokenSource();
		try {
			const build = path.join(directory, 'build');
			const source = path.join(directory, 'main.c');
			const sourceText = `#include <stdarg.h>
#include <stddef.h>
#include <setjmp.h>
#include <cmocka.h>
static void broken(void **state) { (void)state; assert_int_equal(1, 2); }
static void good(void **state) { (void)state; assert_true(1); }
int main(void) {
 const struct CMUnitTest tests[] = { cmocka_unit_test(broken), cmocka_unit_test(good) };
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
			execFileSync('cmake', ['-S', directory, '-B', build, '-G', 'Unix Makefiles']);
			const broken = controller.createTestItem('broken', 'broken');
			const good = controller.createTestItem('good', 'good');
			const diagnostics = new Map<string, { uri: vscode.Uri; diagnostic: vscode.Diagnostic }[]>();
			let output = '';
			const states = new Map<string, string>();
			const run = {
				appendOutput: (text: string) => { output += text; },
				passed: (item: vscode.TestItem) => { states.set(item.id, 'passed'); },
				failed: (item: vscode.TestItem) => { states.set(item.id, 'failed'); },
				skipped: (item: vscode.TestItem) => { states.set(item.id, 'skipped'); },
				errored: (item: vscode.TestItem) => { states.set(item.id, 'errored'); }
			};
			const executable = path.join(build, 'test');
			const cmakeWrapper = path.join(directory, 'custom-cmake');
			const cmakeMarker = path.join(directory, 'cmake-used');
			await fs.writeFile(cmakeWrapper, `#!/bin/sh\nprintf used > "${cmakeMarker}"\nexec cmake "$@"\n`, { mode: 0o700 });
			await buildAndExecute(executable, build, [broken], 'broken', run, token.token, diagnostics, undefined, cmakeWrapper);
			assert.strictEqual(await fs.readFile(cmakeMarker, 'utf8'), 'used');
			assert.strictEqual(states.get('broken'), 'failed');
			assert.strictEqual(parseTestOutput(output).get('good')?.status, 'passed');
			await assert.rejects(fs.access(executable));

			output = '';
			await buildAndExecute(executable, build, [good], 'good', run, token.token, diagnostics);
			assert.strictEqual(states.get('good'), 'errored');
			assert.strictEqual(parseTestOutput(output).get('broken')?.status, 'failed');
			assert.strictEqual((output.match(/\[ RUN\s+\] good/g) ?? []).length, 1);
			await assert.rejects(fs.access(executable));

			await fs.writeFile(source, sourceText.replace('assert_int_equal(1, 2)', 'assert_int_equal(1, 1)'));
			output = '';
			await buildAndExecute(executable, build, [good], 'good', run, token.token, diagnostics);
			assert.strictEqual(states.get('good'), 'passed');
			assert.strictEqual(parseTestOutput(output).get('broken')?.status, 'passed');
			await fs.access(executable);

			output = '';
			await buildAndExecute(executable, build, [good], 'good', run, token.token, diagnostics);
			assert.strictEqual(states.get('good'), 'passed');
			assert.strictEqual(parseTestOutput(output).has('broken'), false, output);
			assert.strictEqual((output.match(/\[ RUN\s+\] good/g) ?? []).length, 1);
		} finally {
			token.dispose();
			controller.dispose();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
