import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { findSourceFiles } from '../extension';

suite('Configurable discovery', () => {
	test('applies include and exclude globs relative to the workspace folder', async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cmocka-discovery-test-'));
		try {
			await fs.mkdir(path.join(directory, 'sources', 'vendor'), { recursive: true });
			await fs.writeFile(path.join(directory, 'sources', 'one.cpp'), '');
			await fs.writeFile(path.join(directory, 'sources', 'two.c'), '');
			await fs.writeFile(path.join(directory, 'sources', 'vendor', 'three.cpp'), '');
			const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(directory), name: 'project', index: 0 };
			const files = await findSourceFiles(folder, 'sources/**/*.cpp', '**/vendor/**');
			assert.deepStrictEqual(files.map(file => path.basename(file.fsPath)), ['one.cpp']);
			const all = await findSourceFiles(folder, 'sources/**/*.cpp', '');
			assert.deepStrictEqual(all.map(file => path.basename(file.fsPath)).sort(), ['one.cpp', 'three.cpp']);
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
