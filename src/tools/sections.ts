import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import {
  createProjectMetricSchema,
  createProjectSectionSchema,
  updateProjectMetricSchema,
  updateProjectSectionSchema,
} from '../schemas.js';
import type { AdminProjectDetailDTO, ProjectMetricDTO, ProjectSectionDTO } from '../types.js';
import { DESTRUCTIVE, MUTATING, runTool } from './shared.js';

async function fetchDetail(
  client: PortfolioClient,
  projectId: string
): Promise<AdminProjectDetailDTO> {
  return client.request<AdminProjectDetailDTO>(`/api/admin/projects/${projectId}`);
}

/**
 * Section and metric CRUD. These are draft fields: editing them does not touch
 * the frozen public snapshot until project_publish is called.
 */
export function registerSectionTools(server: ToolRegistrar, client: PortfolioClient): void {
  server.registerTool(
    'project_section_create',
    {
      title: 'Add a case-study section',
      description:
        'Adds one section (problem, approach, architecture, outcome, or custom) to a project. sortOrder defaults to the end of the list. Section edits are draft-only until project_publish.',
      inputSchema: createProjectSectionSchema.extend({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, ...body } = args;
        const section = await client.request<ProjectSectionDTO>(
          `/api/admin/projects/${projectId}/sections`,
          { method: 'POST', body }
        );
        return { section, note: 'Section added. Call project_publish to push it live.' };
      })
  );

  server.registerTool(
    'project_section_update',
    {
      title: 'Update a case-study section',
      description:
        'Partially updates one section of a project. Section edits are draft-only until project_publish.',
      inputSchema: updateProjectSectionSchema.extend({
        projectId: z.string().uuid(),
        sectionId: z.string().uuid(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, sectionId, ...patch } = args;
        if (Object.keys(patch).length === 0) {
          throw new Error('No fields to update. Provide at least one section field.');
        }
        const section = await client.request<ProjectSectionDTO>(
          `/api/admin/sections/${sectionId}`,
          { method: 'PATCH', body: patch }
        );
        return {
          section,
          note: `Section updated. Call project_publish to push changes for project ${projectId} live.`,
        };
      })
  );

  server.registerTool(
    'project_section_delete',
    {
      title: 'Delete a case-study section',
      description:
        'Permanently deletes one section from a project. Requires confirm to equal the section title or id. Section deletions are draft-only until project_publish.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        sectionId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .describe('Must equal the section title or id. Guards against accidental deletion.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const detail = await fetchDetail(client, args.projectId);
        const section = detail.sections.find((candidate) => candidate.id === args.sectionId);
        if (!section) {
          throw new Error(`Section ${args.sectionId} not found on this project.`);
        }
        if (args.confirm !== section.title && args.confirm !== section.id) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${section.title}" or confirm="${section.id}" to delete this section.`
          );
        }
        const result = await client.request<{ ok: boolean }>(
          `/api/admin/sections/${section.id}`,
          { method: 'DELETE' }
        );
        return {
          ...result,
          deleted: { id: section.id, title: section.title },
          note: 'Section deleted. Call project_publish to update the live snapshot.',
        };
      })
  );

  server.registerTool(
    'project_metric_create',
    {
      title: 'Add a project metric',
      description:
        'Adds one metric callout (label/value) to a project. sortOrder defaults to the end of the list. Metric edits are draft-only until project_publish.',
      inputSchema: createProjectMetricSchema.extend({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, ...body } = args;
        const metric = await client.request<ProjectMetricDTO>(
          `/api/admin/projects/${projectId}/metrics`,
          { method: 'POST', body }
        );
        return { metric, note: 'Metric added. Call project_publish to push it live.' };
      })
  );

  server.registerTool(
    'project_metric_update',
    {
      title: 'Update a project metric',
      description:
        'Partially updates one metric of a project. Metric edits are draft-only until project_publish.',
      inputSchema: updateProjectMetricSchema.extend({
        projectId: z.string().uuid(),
        metricId: z.string().uuid(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, metricId, ...patch } = args;
        if (Object.keys(patch).length === 0) {
          throw new Error('No fields to update. Provide at least one metric field.');
        }
        const metric = await client.request<ProjectMetricDTO>(`/api/admin/metrics/${metricId}`, {
          method: 'PATCH',
          body: patch,
        });
        return {
          metric,
          note: `Metric updated. Call project_publish to push changes for project ${projectId} live.`,
        };
      })
  );

  server.registerTool(
    'project_metric_delete',
    {
      title: 'Delete a project metric',
      description:
        'Permanently deletes one metric from a project. Requires confirm to equal the metric label or id. Metric deletions are draft-only until project_publish.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        metricId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .describe('Must equal the metric label or id. Guards against accidental deletion.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const detail = await fetchDetail(client, args.projectId);
        const metric = detail.metrics.find((candidate) => candidate.id === args.metricId);
        if (!metric) {
          throw new Error(`Metric ${args.metricId} not found on this project.`);
        }
        if (args.confirm !== metric.label && args.confirm !== metric.id) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${metric.label}" or confirm="${metric.id}" to delete this metric.`
          );
        }
        const result = await client.request<{ ok: boolean }>(
          `/api/admin/metrics/${metric.id}`,
          { method: 'DELETE' }
        );
        return {
          ...result,
          deleted: { id: metric.id, label: metric.label },
          note: 'Metric deleted. Call project_publish to update the live snapshot.',
        };
      })
  );
}
