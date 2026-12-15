import * as assert from 'assert';
import { discoverCases, executableForEntry, parseTestOutput, parseTestRun } from '../parsing';

suite('CMocka discovery and results', () => {
	test('finds registrations but not comments or strings', () => {
		const cases = discoverCases(`// cmocka_unit_test(hidden)
const char *s = "cmocka_unit_test(fake)";
cmocka_unit_test(one), cmocka_unit_test_setup_teardown(
 two, setup, teardown);
/* cmocka_unit_test(hidden2) */`);
		assert.deepStrictEqual(cases, [{ name: 'one', line: 2 }, { name: 'two', line: 2 }]);
	});

	test('maps CMake compile database output to target executable', () => {
		assert.strictEqual(executableForEntry({
			directory: '/project/build/example/test',
			file: '/project/lib/example/test/main.c',
			command: 'cc -o CMakeFiles/example_tests.dir/main.c.o -c main.c'
		}), '/project/build/example/test/example_tests');
		assert.strictEqual(executableForEntry({
			directory: '/project/build',
			file: '/project/main.c',
			arguments: ['cc', '-o', 'test folder/CMakeFiles/my_test.dir/main.c.o']
		}), '/project/build/test folder/my_test');
		assert.strictEqual(executableForEntry({
			directory: '/project/build/test',
			file: '/project/main.c',
			output: 'test/CMakeFiles/my_test.dir/main.c.o'
		}, '/project/build'), '/project/build/test/my_test');
		assert.strictEqual(executableForEntry({ directory: '/tmp', file: 'main.c', command: 'cc -c main.c' }), undefined);
	});

	test('distinguishes test results from suite summaries', () => {
		const results = parseTestOutput('[ RUN      ] first\n[       OK ] first\n[ RUN      ] second\n[  FAILED  ] second\n[ RUN      ] third\n[  SKIPPED ] third\n[  FAILED  ] 1 test(s).\n');
		assert.deepStrictEqual([...results].map(([name, value]) => [name, value.status]), [['first', 'passed'], ['second', 'failed'], ['third', 'skipped']]);
	});

	test('associates assertion locations with the correct failed test', () => {
		const results = parseTestOutput(`[build] [ RUN      ] first
[build] [  ERROR   ] --- 1 != 2
[build] [   LINE   ] --- /source/first.c:12: error: Failure!
[build] [  FAILED  ] first
[build] [ RUN      ] second
[build] [  ERROR   ] --- 0 is not true
[build] [   LINE   ] --- ../second.c:34: error: Failure!
[build] [  FAILED  ] second
[build] [  FAILED  ] first
`);
		assert.deepStrictEqual([...results], [
			['first', { status: 'failed', failures: [{ file: '/source/first.c', line: 12, message: '1 != 2' }] }],
			['second', { status: 'failed', failures: [{ file: '../second.c', line: 34, message: '0 is not true' }] }]
		]);
	});

	test('handles test output without a newline before CMocka markers', () => {
		const { results, incompleteTest } = parseTestRun(`[build] [ RUN      ] first
[build] application output[       OK ] first
[build] [ RUN      ] second
[build] partial output[  ERROR   ] --- 1 != 0
[build] more output[   LINE   ] --- /source/test.c:12: error: Failure!
[build] text[  FAILED  ] second
[build] [ RUN      ] third
stack smashing detected
`);
		assert.strictEqual(results.get('first')?.status, 'passed');
		assert.deepStrictEqual(results.get('second'), {
			status: 'failed',
			failures: [{ file: '/source/test.c', line: 12, message: '1 != 0' }]
		});
		assert.strictEqual(incompleteTest, 'third');
		assert.strictEqual(parseTestOutput('[ RUN      ] first\n[       OK ] first\n[ RUN      ] first\n').has('first'), false);
	});
});
