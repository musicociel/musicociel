import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

interface WorkflowStep {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  needs?: string | string[];
  if?: string;
  environment?: string;
  env?: Record<string, string>;
  steps: WorkflowStep[];
}

const workflowPath = fileURLToPath(
  new URL("../../../.github/workflows/release.yml", import.meta.url),
);
const workflow = parse(readFileSync(workflowPath, "utf8")) as {
  on: {
    workflow_dispatch: {
      inputs: Record<string, { type?: string; default?: boolean }>;
    };
  };
  jobs: Record<string, WorkflowJob>;
};
const ciWorkflowPath = fileURLToPath(
  new URL("../../../.github/workflows/ci.yml", import.meta.url),
);
const ciWorkflow = parse(readFileSync(ciWorkflowPath, "utf8")) as {
  jobs: Record<string, WorkflowJob>;
};

function needsList(job: WorkflowJob): string[] {
  return Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
}

function allSteps(): Array<{ job: string; step: WorkflowStep }> {
  return Object.entries(workflow.jobs).flatMap(([job, value]) =>
    value.steps.map((step) => ({ job, step })),
  );
}

describe("release workflow publishing targets", () => {
  it("offers independent GitHub Pages and coupled npm/Docker checkboxes", () => {
    const inputs = workflow.on.workflow_dispatch.inputs;
    expect(inputs.publish_pages).toMatchObject({
      type: "boolean",
      default: true,
    });
    expect(inputs.publish_npm_docker).toMatchObject({
      type: "boolean",
      default: true,
    });
    expect(needsList(workflow.jobs.publish!)).toEqual(["validate"]);
    expect(workflow.jobs.publish?.environment).toBe("release");
    expect(workflow.jobs.publish?.if).toBeUndefined();
    expect(needsList(workflow.jobs["pages-deploy"]!)).toEqual(["publish"]);
    expect(workflow.jobs["pages-deploy"]?.if).toContain("inputs.publish_pages");
    expect(workflow.jobs.build).toBeUndefined();

    const validation = workflow.jobs.validate!.steps.find(
      (step) => step.name === "Validate release inputs",
    );
    expect(validation?.run).toContain("Select at least one publishing target.");
    expect(validation?.run).toContain("Invalid version:");
  });

  it("builds once inside the image and reuses that image for npm and Pages", () => {
    const publishSteps = workflow.jobs.publish!.steps;
    const imageBuilds = allSteps().filter(({ step }) =>
      step.run?.includes("podman build"),
    );
    expect(imageBuilds).toHaveLength(1);
    expect(imageBuilds[0]?.job).toBe("publish");

    expect(
      allSteps().filter(
        ({ step }) =>
          step.run?.includes("npm run build") || step.run?.includes("npm ci"),
      ),
    ).toEqual([]);

    const versionIndex = publishSteps.findIndex((step) =>
      step.run?.includes("npm --workspace musicociel version"),
    );
    const imageIndex = publishSteps.findIndex(
      (step) => step.name === "Build image",
    );
    expect(versionIndex).toBeGreaterThanOrEqual(0);
    expect(imageIndex).toBeGreaterThan(versionIndex);
    expect(publishSteps[imageIndex]?.run).toContain(
      '--build-arg MUSICOCIEL_VERSION="$TAG"',
    );
    expect(publishSteps[imageIndex]?.run).toContain(
      '--build-arg MUSICOCIEL_COMMIT="${{ github.sha }}"',
    );

    const pack = publishSteps.find(
      (step) => step.name === "Pack npm artifact with the image",
    );
    expect(pack?.if).toContain("inputs.publish_npm_docker");
    expect(pack?.run).toContain("npm pack /app --pack-destination /tmp/pack");
    expect(pack?.run).toContain(
      "podman run --rm --userns=keep-id:uid=1000,gid=1000 -e HOME=/tmp",
    );
    expect(pack?.run).toContain('-v "$PWD/release-package:/tmp/pack"');
    expect(pack?.run).not.toContain("podman cp");
    expect(pack?.run).not.toContain("podman rm");

    const npmPublish = publishSteps.find(
      (step) => step.name === "Publish npm package",
    );
    expect(npmPublish?.run).toContain(
      'npm publish "./release-package/musicociel-${TAG}.tgz"',
    );

    const pagesBuild = publishSteps.find(
      (step) => step.name === "Build static site with the image",
    );
    expect(pagesBuild?.if).toContain("inputs.publish_pages");
    expect(pagesBuild?.run).toContain(
      "podman run --rm --userns=keep-id:uid=1000,gid=1000 -e HOME=/tmp",
    );
    expect(pagesBuild?.run).toContain('-v "$PWD/dist-pages:/tmp/pages"');
    expect(pagesBuild?.run).toContain(
      '"$IMAGE_REPO:$TAG" publish --out /tmp/pages',
    );
    expect(pagesBuild?.run).not.toContain("podman cp");
    expect(pagesBuild?.run).not.toContain("podman rm");
  });

  it("keeps npm and Docker publication coupled to the same image build", () => {
    const publishSteps = workflow.jobs.publish!.steps;
    for (const name of [
      "Pack npm artifact with the image",
      "Log in to GHCR",
      "Tag the repository",
      "Publish npm package",
      "Push image",
    ]) {
      const step = publishSteps.find((item) => item.name === name);
      expect(step?.if, `${name} condition`).toContain(
        "inputs.publish_npm_docker",
      );
    }

    const imageBuild = publishSteps.find((step) => step.name === "Build image");
    const npmPublish = publishSteps.find(
      (step) => step.name === "Publish npm package",
    );
    const imagePush = publishSteps.find((step) => step.name === "Push image");
    expect(imageBuild?.run).toContain('--tag "$IMAGE_REPO:$TAG"');
    expect(npmPublish?.run).toContain("musicociel-${TAG}.tgz");
    expect(imagePush?.run).toContain('podman push "$IMAGE_REPO:$TAG"');
  });

  it("keeps the Dockerfile as one unconditional source build", () => {
    const dockerfilePath = fileURLToPath(
      new URL("../../../Dockerfile", import.meta.url),
    );
    const dockerfile = readFileSync(dockerfilePath, "utf8");
    expect(dockerfile).toContain("RUN npm ci");
    expect(dockerfile).toContain("npm run build");
    expect(dockerfile).toContain("npm pack --workspace musicociel");
    expect(dockerfile).not.toContain("MUSICOCIEL_PACKAGE");
    expect(dockerfile).not.toContain(".docker-package");
    expect(dockerfile).not.toContain("delete pkg.devDependencies");
  });

  it("creates the semver git tag only as part of npm/Docker publishing", () => {
    const publishTag = workflow.jobs.publish!.steps.find(
      (step) => step.name === "Tag the repository",
    );
    expect(publishTag).toBeDefined();
    expect(publishTag?.if).toContain("inputs.publish_npm_docker");
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (name === "publish") continue;
      expect(
        job.steps.some((step) => step.run?.includes("git tag")),
        `${name} must not create the release tag`,
      ).toBe(false);
    }
  });
});

describe("CI release build parity", () => {
  it("uses the release image build and artifact steps with a CI-only tag", () => {
    const podmanJob = ciWorkflow.jobs.podman;
    expect(podmanJob?.env).toMatchObject({
      IMAGE_REPO: "localhost/musicociel",
      TAG: "0.0.0-ci",
    });

    const releaseSteps = workflow.jobs.publish!.steps;
    const ciSteps = podmanJob!.steps;
    for (const name of [
      "Set package version",
      "Build image",
      "Pack npm artifact with the image",
      "Build static site with the image",
    ]) {
      const releaseStep = releaseSteps.find((step) => step.name === name);
      const ciStep = ciSteps.find((step) => step.name === name);
      expect(ciStep?.run, name).toBe(releaseStep?.run);
    }

    const ciRuns = ciSteps.map((step) => step.run ?? "").join("\n");
    expect(ciRuns).not.toContain("podman push");
    expect(ciRuns).not.toContain("npm publish");
    expect(ciRuns).not.toContain("git tag");
  });
});
