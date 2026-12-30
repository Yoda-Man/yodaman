/**
 * LOAD-BEARING — DO NOT DELETE BECAUSE "NOTHING IMPORTS IT".
 *
 * Loaded at runtime by ToolBox.loadPlugins() (backend/infrastructure/ToolBox.js),
 * which readdirSync()s this directory and require()s each .js file. There is no
 * static import anywhere in the codebase, so knip, IDE "unused file" hints, and
 * any basename-matching scan will all report this file as dead. It is not.
 *
 */
const graphifyService = require('../backend/infrastructure/GraphifyService');

module.exports = {
    name: 'graphify',
    description: 'Queries, explains, and traverses the mandatory Graphify workspace knowledge graph.',
    permissions: ['read', 'search'],
    parameters: {
        action: 'query | explain | path | affected | status | build',
        path: 'Absolute workspace path',
        workspacePath: 'Absolute workspace path (same as path; what "Run graphify" fills in)',
        query: 'Natural language graph query for action=query',
        node: 'Graph node name for action=explain',
        source: 'Source node for action=path',
        target: 'Target node for action=path'
    },
    async execute(parameters = {}) {
        // "Run graphify" names no action and no query: report the graph's status.
        const action = parameters.action || (parameters.query ? 'query' : 'status');
        // Required here, not above: ToolBox loads this file. Same folder rules as every built-in tool.
        const projectPath = require('../backend/infrastructure/ToolBox')
            .resolveAllowedPath(parameters.path || parameters.workspacePath || process.cwd());

        if (action === 'status') {
            return graphifyService.status(projectPath);
        }

        if (action === 'build') {
            return graphifyService.build(projectPath, { update: true });
        }

        if (action === 'explain') {
            if (!parameters.node) throw new Error('node is required for graphify explain');
            return {
                explanation: await graphifyService.explain(parameters.node, projectPath),
                graphPath: graphifyService.graphPath(projectPath)
            };
        }

        if (action === 'path') {
            if (!parameters.source || !parameters.target) {
                throw new Error('source and target are required for graphify path');
            }
            return {
                result: await graphifyService.pathBetween(parameters.source, parameters.target, projectPath),
                graphPath: graphifyService.graphPath(projectPath)
            };
        }

        if (action === 'affected') {
            if (!parameters.node) throw new Error('node is required for graphify affected');
            return {
                impact: await graphifyService.affected(parameters.node, projectPath, {
                    depth: parameters.depth || 2,
                    relations: parameters.relations || []
                }),
                graphPath: graphifyService.graphPath(projectPath)
            };
        }

        if (!parameters.query) throw new Error('query is required for graphify query');
        return {
            insights: await graphifyService.query(parameters.query, projectPath),
            graphPath: graphifyService.graphPath(projectPath)
        };
    }
};
