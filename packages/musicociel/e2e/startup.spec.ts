import { expect, test } from "./fixtures.js";

test("first server startup prints a bootstrap admin link and subsequent startups do not", async ({
  server,
}) => {
  expect(/Initial admin link:.*#s=/u.test(server.output())).toBe(true);
  await server.stop();
  await server.start();
  expect(/Initial admin link:|#s=/u.test(server.output())).toBe(false);
});

test("a fresh server without libraries shows the empty admin state", async ({
  emptyServer,
  page,
}) => {
  await page.goto(emptyServer.localUrl);
  await expect(
    page.getByText("No libraries yet.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add a library", exact: true }),
  ).toBeVisible();
  const response = await page.request.get(
    `${emptyServer.localUrl}/api/libraries`,
  );
  expect(response.status()).toBe(200);
  await expect(response.json()).resolves.toEqual([]);
});
