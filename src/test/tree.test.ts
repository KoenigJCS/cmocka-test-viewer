import * as assert from 'assert';
import * as vscode from 'vscode';
import { addSuite, isSelected, suiteParent } from '../extension';

suite('CMocka test tree', () => {
	test('groups source files by workspace and directory without merging names', () => {
		const controller = vscode.tests.createTestController('cmocka-tree-test', 'Tree test');
		try {
			const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file('/project'), name: 'project', index: 0 };
			const other: vscode.WorkspaceFolder = { uri: vscode.Uri.file('/other'), name: 'other', index: 1 };
			const parent = suiteParent(controller, folder, vscode.Uri.file('/project/lib/first/test/main.c'));
			assert.strictEqual(parent.label, 'test');
			assert.strictEqual(parent.parent?.label, 'first');
			assert.strictEqual(parent.parent?.parent?.label, 'lib');
			assert.strictEqual(parent.parent?.parent?.parent?.label, 'project');
			assert.strictEqual(suiteParent(controller, folder, vscode.Uri.file('/project/lib/first/test/another.c')), parent);
			const sibling = suiteParent(controller, folder, vscode.Uri.file('/project/lib/second/test/main.c'));
			assert.notStrictEqual(sibling.id, parent.id);
			assert.strictEqual(sibling.parent?.label, 'second');
			assert.notStrictEqual(suiteParent(controller, other, vscode.Uri.file('/other/lib/first/test/main.c')).id, parent.id);
			assert.strictEqual(suiteParent(controller, folder, vscode.Uri.file('/project/main.c')).label, 'project');
		} finally {
			controller.dispose();
		}
	});

	test('selects and excludes tests through ancestors', () => {
		const controller = vscode.tests.createTestController('cmocka-selection-test', 'Selection test');
		try {
			const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file('/project'), name: 'project', index: 0 };
			const parent = suiteParent(controller, folder, vscode.Uri.file('/project/lib/test/main.c'));
			const file = controller.createTestItem('file', 'main.c');
			const first = controller.createTestItem('first', 'first');
			const second = controller.createTestItem('second', 'second');
			parent.children.add(file);
			file.children.add(first);
			file.children.add(second);
			const none = new Set<string>();
			assert.ok(isSelected(first, undefined, none));
			assert.ok(isSelected(first, new Set([parent.id]), none));
			assert.ok(isSelected(first, new Set([file.id]), none));
			assert.ok(isSelected(first, new Set([first.id]), none));
			assert.ok(!isSelected(second, new Set([first.id]), none));
			assert.ok(!isSelected(first, new Set([parent.id]), new Set([file.id])));
			assert.ok(!isSelected(first, new Set([first.id]), new Set([parent.id])));
			assert.ok(!isSelected(first, undefined, new Set([first.id])));
			assert.ok(isSelected(second, undefined, new Set([first.id])));
		} finally {
			controller.dispose();
		}
	});

	test('hides matching folders and files without losing suite membership or selection', () => {
		const controller = vscode.tests.createTestController('cmocka-hidden-tree-test', 'Hidden tree test');
		try {
			const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file('/project'), name: 'project', index: 0 };
			const hiddenFolders = /(^|\/)test$/;
			const hiddenFiles = /(^|\/)test\/main\.c$/;
			const first = addSuite(controller, folder, vscode.Uri.file('/project/lib/first/test/main.c'),
				[{ name: 'one', line: 3 }, { name: 'two', line: 4 }], [{ executable: '/build/first', buildDirectory: '/build' }], hiddenFolders, hiddenFiles);
			const parent = first.items[0].parent;
			assert.strictEqual(parent?.label, 'first');
			assert.strictEqual(first.items[1].parent, parent);
			assert.strictEqual(first.items[0].uri?.fsPath, '/project/lib/first/test/main.c');
			assert.strictEqual(first.items[0].range?.start.line, 3);
			assert.strictEqual(first.target?.executable, '/build/first');
			assert.ok(isSelected(first.items[0], new Set([parent!.id]), new Set()));
			assert.ok(!isSelected(first.items[1], new Set([first.items[0].id]), new Set()));

			const second = addSuite(controller, folder, vscode.Uri.file('/project/lib/first/other/main.c'),
				[{ name: 'one', line: 1 }], [{ executable: '/build/second', buildDirectory: '/build' }], hiddenFolders, hiddenFiles);
			assert.strictEqual(second.items[0].parent?.label, 'main.c');
			assert.strictEqual(second.items[0].parent?.parent?.label, 'other');
			assert.notStrictEqual(first.items[0].id, second.items[0].id);

			const fileShown = addSuite(controller, folder, vscode.Uri.file('/project/lib/first/test/another.c'),
				[{ name: 'one', line: 2 }], [], hiddenFolders, hiddenFiles);
			assert.strictEqual(fileShown.items[0].parent?.label, 'another.c');
			assert.strictEqual(fileShown.items[0].parent?.parent, parent);

			const folderShown = addSuite(controller, folder, vscode.Uri.file('/project/lib/second/test/main.c'),
				[{ name: 'one', line: 2 }], [], undefined, hiddenFiles);
			assert.strictEqual(folderShown.items[0].parent?.label, 'test');
			assert.strictEqual(folderShown.items[0].parent?.parent?.label, 'second');
		} finally {
			controller.dispose();
		}
	});
});
