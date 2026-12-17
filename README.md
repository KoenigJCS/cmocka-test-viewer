# CMocka Test Viewer

Discover and run CMocka tests in VS Code's Testing view. Tests appear in a source-directory tree, and assertion failures link to their source lines.

Download the VSIX from [GitHub Releases](https://github.com/KoenigJCS/cmocka-test-viewer/releases), then use **Extensions: Install from VSIX...** in VS Code.

## Setup

1. Open and trust a workspace containing a CMake project with CMocka 2.x tests.
2. Configure a native build with `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`.
3. If the build directory is not `build`, set `cmockaTestViewer.buildDirectories`.
4. Open Testing and refresh, or run **CMocka: Refresh Tests** after changing sources or CMake configuration.

The extension does not configure CMake. It maps registered cases to targets using `compile_commands.json`. A suite with no unique target is reported as an error when run.

## Running tests

**Build and Run** builds the selected target and runs the selected cases. CMake post-build commands run without a test filter, so a rebuild may run the entire suite and fail because of an unselected test. If the build did not already run the selected cases, a single case is run with `CMOCKA_TEST_FILTER`. A complete suite runs together, preserving its ordering and group setup/teardown. Tests that depend on earlier cases may need the whole suite.

If a post-build test fails and Make deletes the executable, the extension reports the failure from its own build output. It cannot read output from a separate CMake Tools build or terminal task. Use **Run without building** for an existing executable.

Assertions appear at the reported source line and in Problems. Go to Test opens the first reported failure; a passing rerun returns it to its registration. Rerunning clears that test's diagnostics; refreshing clears all CMocka diagnostics.

## Settings

All settings use the `cmockaTestViewer.` prefix and can be set per workspace folder:

| Setting | Default | Purpose |
| --- | --- | --- |
| `buildDirectories` | `["build"]` | Build directories containing `compile_commands.json`, relative to the workspace folder or absolute. |
| `sourceInclude` | `**/*.{c,cc,cpp,cxx}` | Workspace-relative VS Code glob for source discovery. |
| `sourceExclude` | `**/{build,build_*,node_modules,.git}/**` | Workspace-relative exclusion glob; empty disables exclusions. |
| `cmakePath` | `cmake` | CMake executable on `PATH` or an absolute path. |
| `gcovPath` | `gcov` | Matching GCC gcov executable on `PATH` or an absolute path. |
| `cygwinRoot` | `""` | Windows only: Cygwin installation directory (for example `C:\cygwin64`); adds its `bin` to the process `PATH` and translates Cygwin paths. |
| `tree_folder_hidden` | `(^\|/)test$` | JavaScript regex for directory paths to hide in the tree. |
| `tree_file_hidden` | `(^\|/)test/main\.c$` | JavaScript regex for file paths to hide in the tree. |

Tree patterns match workspace-relative paths with `/` separators; an empty regex shows all nodes of that type. Hidden nodes promote their children. Settings changes refresh discovery.

## Coverage

The **Coverage (gcov)** profile shows line coverage in Testing and the editor. Build tests and dependencies with GCC `--coverage`, select that build directory, and use the matching gcov. For example, configure with `-DCMAKE_C_FLAGS="--coverage -O0 -g" -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`. Use one build per suite to avoid ambiguous targets.

Coverage counters are isolated per run; existing `.gcda` files are not changed. Coverage requires local native GCC/gcov builds on Unix-like systems; Clang, embedded targets, and per-test coverage attribution are not supported.

## Limitations and troubleshooting

- Discovery recognizes `cmocka_unit_test` and its setup, teardown, and prestate variants, but does not evaluate preprocessor conditions or custom registration macros.
- Executables must support CMocka's environment filters and standard output (CMocka 2.x). Older versions do not support the required test filters. Source changes require a rebuild to update executable line numbers.
- Cygwin path translation supports the default root, `/cygdrive/<drive>`, `/usr/bin`, and `/usr/lib` mappings, but not custom `/etc/fstab` mounts.
- Check the **CMocka Test Viewer** output channel for discovery and build errors. Invalid regexes, missing tools, and unavailable build databases are reported there or in the test result.

## Releasing

Set the version in `package.json` and `package-lock.json`, commit it, and push a matching tag such as `v0.0.1`. GitHub Actions tests and packages the extension, then creates a release with its VSIX attached. Tags containing a prerelease suffix create prereleases. The workflow needs Actions permission to write repository contents.

