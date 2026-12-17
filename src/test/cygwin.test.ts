import * as assert from 'assert';
import { toHostPath, toolEnvironment } from '../cygwin';
import { sourceKey } from '../extension';

suite('Cygwin support', () => {
	test('translates default Cygwin mounts and leaves other paths alone', () => {
		const root = 'C:\\cygwin64';
		assert.strictEqual(toHostPath('/home/user/test.c', root), 'C:\\cygwin64\\home\\user\\test.c');
		assert.strictEqual(toHostPath('/cygdrive/c/project/test.c', root), 'c:\\project\\test.c');
		assert.strictEqual(toHostPath('/cygdrive/C', root), 'C:\\');
		assert.strictEqual(toHostPath('/usr/bin/gcc', root), 'C:\\cygwin64\\bin\\gcc');
		assert.strictEqual(toHostPath('/usr/lib/libc.a', root), 'C:\\cygwin64\\lib\\libc.a');
		assert.strictEqual(toHostPath('c:/project/test.c', root), 'c:/project/test.c');
		assert.strictEqual(toHostPath('../test.c', root), '../test.c');
		assert.strictEqual(toHostPath('//server/share/test.c', root), '//server/share/test.c');
		assert.strictEqual(toHostPath('/home/user/test.c', ''), '/home/user/test.c');
	});

	test('prepends Cygwin bin without changing the original environment', () => {
		const base = { Path: 'C:\\Windows', OTHER: 'value' };
		assert.deepStrictEqual(toolEnvironment('C:\\cygwin64', base), { Path: 'C:\\cygwin64\\bin;C:\\Windows', OTHER: 'value' });
		assert.deepStrictEqual(toolEnvironment('C:\\cygwin64', {}), { PATH: 'C:\\cygwin64\\bin' });
		assert.deepStrictEqual(toolEnvironment('', base), base);
		assert.strictEqual(base.Path, 'C:\\Windows');
	});

	test('matches source paths using host case rules', () => {
		if (process.platform === 'win32') {
			assert.strictEqual(sourceKey('C:\\Project\\Test.c'), sourceKey('c:\\project\\test.c'));
		} else {
			assert.notStrictEqual(sourceKey('/Project/Test.c'), sourceKey('/project/test.c'));
		}
	});
});
