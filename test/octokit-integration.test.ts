import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Octokit } from 'octokit';
import { createOctokitLabelClient } from '../src/sync-org-labels.ts';

interface RecordedRequest {
  method: string;
  url: string;
  body: unknown;
}

describe('Octokit integration', () => {
  it('paginates org repos, creates labels, and percent-encodes special label names on updateLabel', async () => {
    const requests: RecordedRequest[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      requests.push({ method, url, body: rawBody });

      if (method === 'GET' && url === 'https://api.github.com/orgs/w3ctag/repos?type=all&per_page=100') {
        return new Response(
          JSON.stringify([{ name: 'repo-one', archived: false, disabled: false, fork: false }]),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              link: '<https://api.github.com/orgs/w3ctag/repos?type=all&per_page=100&page=2>; rel="next"',
            },
          },
        );
      }

      if (method === 'GET' && url === 'https://api.github.com/orgs/w3ctag/repos?type=all&per_page=100&page=2') {
        return new Response(
          JSON.stringify([{ name: 'repo-two', archived: true, disabled: false, fork: false }]),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }

      if (method === 'POST' && url === 'https://api.github.com/repos/w3ctag/repo-one/labels') {
        return new Response(JSON.stringify(rawBody), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (method === 'PATCH') {
        return new Response(JSON.stringify({ name: rawBody?.new_name ?? 'updated' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const octokit = new Octokit({
      auth: 'test-token',
      request: { fetch: mockFetch },
    });
    const client = createOctokitLabelClient(octokit);

    const repos = await client.listOrgRepos('w3ctag');
    assert.deepEqual(repos, [
      { name: 'repo-one', archived: false, disabled: false, fork: false },
      { name: 'repo-two', archived: true, disabled: false, fork: false },
    ]);

    await client.createLabel({
      owner: 'w3ctag',
      repo: 'repo-one',
      name: 'triage',
      color: '006b75',
      description: 'Needs triage',
    });

    await client.updateLabel({
      owner: 'w3ctag',
      repo: 'repo-one',
      name: 'agenda+',
      color: 'fba711',
      description: 'Add to agenda',
    });
    await client.updateLabel({
      owner: 'w3ctag',
      repo: 'repo-one',
      name: 'Meeting: Atlantic',
      color: 'c2e0c6',
      description: 'Atlantic meeting',
    });
    await client.updateLabel({
      owner: 'w3ctag',
      repo: 'repo-one',
      name: 'area/frontend',
      new_name: 'Area/Frontend',
      color: '1d76db',
      description: 'Frontend work',
    });

    const postRequests = requests.filter((r) => r.method === 'POST');
    assert.deepEqual(postRequests, [
      {
        method: 'POST',
        url: 'https://api.github.com/repos/w3ctag/repo-one/labels',
        body: {
          name: 'triage',
          color: '006b75',
          description: 'Needs triage',
        },
      },
    ]);

    const patchUrls = requests.filter((r) => r.method === 'PATCH').map((r) => r.url);
    assert.deepEqual(patchUrls, [
      'https://api.github.com/repos/w3ctag/repo-one/labels/agenda%2B',
      'https://api.github.com/repos/w3ctag/repo-one/labels/Meeting%3A%20Atlantic',
      'https://api.github.com/repos/w3ctag/repo-one/labels/area%2Ffrontend',
    ]);
  });
});
