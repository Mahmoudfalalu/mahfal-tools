import {ToolError} from "../../../packages/core/types.js";

type Operation =
  | "list_pipelines"
  | "get_pipeline"
  | "list_pipeline_workflows"
  | "list_workflow_jobs"
  | "get_job"
  | "get_tests"
  | "list_artifacts"
  | "get_artifact";

interface CircleCiInput {
  operation: Operation;
  project_slug?: string;
  pipeline_id?: string;
  workflow_id?: string;
  job_id?: string;
  job_number?: number;
  page_token?: string;
  artifact_url?: string;
}

const BASE_URL = "https://circleci.com/api/v2";
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

function projectPath(slug: string): string {
  const parts = slug.split("/");
  if (parts.length !== 3 || !["gh", "bb", "circleci"].includes(parts[0]) ||
      parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part))) {
    throw new ToolError("INVALID_PROJECT_SLUG", "Use a CircleCI project slug such as gh/owner/repository.");
  }
  return parts.map(encodeURIComponent).join("/");
}

function required(value: string | undefined, field: string): string {
  if (!value || value.trim().length === 0 || value.length > 256) {
    throw new ToolError("MISSING_PARAMETER", `A valid ${field} is required.`);
  }
  return value;
}

function endpoint(input: CircleCiInput): {path: string; projectSlug?: string} {
  switch (input.operation) {
    case "list_pipelines": {
      const slug = required(input.project_slug ?? process.env.CIRCLECI_PROJECT_SLUG, "project_slug");
      return {path: `/project/${projectPath(slug)}/pipeline`, projectSlug: slug};
    }
    case "get_pipeline":
      return {path: `/pipeline/${encodeURIComponent(required(input.pipeline_id, "pipeline_id"))}`};
    case "list_pipeline_workflows":
      return {path: `/pipeline/${encodeURIComponent(required(input.pipeline_id, "pipeline_id"))}/workflow`};
    case "list_workflow_jobs":
      return {path: `/workflow/${encodeURIComponent(required(input.workflow_id, "workflow_id"))}/job`};
    case "get_job":
      return {path: `/jobs/${encodeURIComponent(required(input.job_id, "job_id"))}`};
    case "get_tests": {
      const slug = required(input.project_slug ?? process.env.CIRCLECI_PROJECT_SLUG, "project_slug");
      if (!Number.isSafeInteger(input.job_number) || (input.job_number ?? 0) < 1) {
        throw new ToolError("MISSING_PARAMETER", "A positive job_number is required.");
      }
      return {path: `/project/${projectPath(slug)}/${input.job_number}/tests`, projectSlug: slug};
    }
    case "list_artifacts": {
      const slug = required(input.project_slug ?? process.env.CIRCLECI_PROJECT_SLUG, "project_slug");
      if (!Number.isSafeInteger(input.job_number) || (input.job_number ?? 0) < 1) {
        throw new ToolError("MISSING_PARAMETER", "A positive job_number is required.");
      }
      return {path: `/project/${projectPath(slug)}/${input.job_number}/artifacts`, projectSlug: slug};
    }
  }
}

export async function handleCircleCiInspector(rawInput: unknown): Promise<Record<string, unknown>> {
  const input = rawInput as CircleCiInput;
  const token = process.env.CIRCLECI_API_TOKEN;
  if (!token || token.trim().length === 0) {
    throw new ToolError("CIRCLECI_NOT_CONFIGURED", "Set CIRCLECI_API_TOKEN in the MAHFAL Tools server environment.", 503);
  }

  if (input.operation === "get_artifact") {
    let artifactUrl: URL;
    try {
      artifactUrl = new URL(required(input.artifact_url, "artifact_url"));
    } catch {
      throw new ToolError("INVALID_ARTIFACT_URL", "A valid CircleCI artifact URL is required.");
    }
    if (artifactUrl.protocol !== "https:" ||
        !(artifactUrl.hostname === "circle-artifacts.com" || artifactUrl.hostname.endsWith(".circle-artifacts.com")) ||
        artifactUrl.username || artifactUrl.password) {
      throw new ToolError("INVALID_ARTIFACT_URL", "Artifact downloads are restricted to HTTPS CircleCI artifact hosts.");
    }
    let artifactResponse: Response;
    try {
      artifactResponse = await fetch(artifactUrl, {
        method: "GET",
        headers: {"Circle-Token": token, Accept: "text/plain, application/xml, application/json"},
        signal: AbortSignal.timeout(15_000)
      });
    } catch {
      throw new ToolError("CIRCLECI_NETWORK_ERROR", "Could not download the CircleCI artifact.", 502);
    }
    if (!artifactResponse.ok) {
      throw new ToolError("CIRCLECI_ARTIFACT_ERROR", `CircleCI artifact download failed with HTTP ${artifactResponse.status}.`, 502);
    }
    const contentType = artifactResponse.headers.get("content-type") ?? "application/octet-stream";
    const content = await artifactResponse.text();
    if (Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024) {
      throw new ToolError("CIRCLECI_ARTIFACT_TOO_LARGE", "Text artifact exceeded the 2 MB safety limit.", 413);
    }
    if (content.includes("\\u0000") || content.includes("\\uFFFD")) {
      throw new ToolError("CIRCLECI_ARTIFACT_NOT_TEXT", "This artifact is not valid UTF-8 text and cannot be displayed.", 415);
    }
    return {operation: input.operation, data: {content_type: contentType, content}};
  }

  const target = endpoint(input);
  const url = new URL(BASE_URL + target.path);
  if (input.page_token) {
    if (input.page_token.length > 2048) throw new ToolError("INVALID_PAGE_TOKEN", "page_token is too long.");
    url.searchParams.set("page-token", input.page_token);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    throw new ToolError("CIRCLECI_NETWORK_ERROR", "Could not reach CircleCI. Check network connectivity and try again.", 502);
  }

  const body = await response.text();
  if (body.length > MAX_RESPONSE_BYTES) {
    throw new ToolError("CIRCLECI_RESPONSE_TOO_LARGE", "CircleCI response exceeded the 5 MB safety limit.", 502);
  }

  let data: unknown;
  try {
    data = body ? JSON.parse(body) : {};
  } catch {
    throw new ToolError("CIRCLECI_INVALID_RESPONSE", "CircleCI returned a non-JSON response.", 502);
  }

  if (!response.ok) {
    const status = response.status === 401 || response.status === 403 ? 502 : response.status;
    const message = response.status === 401
      ? "CircleCI rejected the API token. Check CIRCLECI_API_TOKEN."
      : response.status === 403
        ? "The CircleCI token does not have permission to read this project."
        : response.status === 404
          ? "The requested CircleCI resource was not found."
          : response.status === 429
            ? "CircleCI rate limit reached. Retry after a short delay."
            : `CircleCI API request failed with HTTP ${response.status}.`;
    throw new ToolError("CIRCLECI_API_ERROR", message, status, {status: response.status});
  }

  return {
    operation: input.operation,
    ...(target.projectSlug ? {project_slug: target.projectSlug} : {}),
    data
  };
}
