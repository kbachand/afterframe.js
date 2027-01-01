# Security maintenance

Treat scene source and pass contracts as application code under source control. Compile trusted files during a build, at application boot or once when the browser loads a scene. When passing precompiled data to the browser, use an escaped data attribute or a dedicated JSON asset. The grammar has no evaluation of application expressions, file imports, network operations or user-generated shader code.

The version 1 runtime matches each pass and input against its adapter contract and uses strict numeric comparisons. Unsupported policies leave rendering enabled. The version 2 runtime validates bounded finite keys and snapshots each track at load. A policy can still produce incorrect output if its adapter incorrectly reports that a pass has zero contribution. Review every new binding and verify its negative, positive and transition cases.

Keep GLSL and WGSL modules application-authored. Validate parameters before using them to allocate GPU memory or select dispatch dimensions. Limit the number and lifetime of contexts and buffers. On context or device loss, release references to the invalid generation and reconstruct from trusted scene data. Keep readback in diagnostics unless an application feature requires it.

The core adds no third-party dependencies. Include the host application's chosen build tools, browser pipeline and graphics libraries in its dependency scans. Rerun the visual and lifecycle comparisons after upgrading a renderer.

Report suspected security issues using [GitHub's private vulnerability reporting form](https://github.com/kbachand/afterframe.js/security/advisories/new). Include the Afterframe commit, runtime versions, affected API and the smallest fixture needed to reproduce the issue. Remove credentials and saved application data from attachments.
