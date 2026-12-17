# Changelog

## [0.1.0]

- Add opt-in Cygwin path and tool support on Windows; custom `/etc/fstab` mounts are not supported.
- Run post-build tests without a single-test filter, preventing incomplete suites from being treated as tested.
- Document the CMocka 2.x requirement and use it in release tests.
- Discover CMocka cases in the Testing view and run individual tests or suites.
- Report assertion locations and GCC line coverage.
- Configure source discovery, build directories, tools, and tree layout per workspace.