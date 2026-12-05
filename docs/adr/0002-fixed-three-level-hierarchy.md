# Fixed three-level hierarchy, kept apart from blocked-by

The hierarchy is fixed at three levels: an epic (always top level, never nested), issues under it, and sub-issues under those. It is stored separately from blocked-by dependencies. GitHub allows eight levels and Jira lets admins reshape the hierarchy, which later breaks parent links; a fixed shape keeps epic rows on the board simple and gives agents one sub-issue level to split their work. Mixing containment into the dependency graph (as Vikunja does) was rejected because it muddles "part of" with "must wait for".

## Consequences

The server rejects a parent change that makes an issue its own ancestor, any blocked-by that forms a cycle, and any blocked-by between an issue and its own ancestor or descendant. Errors name the offending path.
