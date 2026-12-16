// Reads public GitHub data for the configured user and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a message and exits cleanly (render.mjs then uses sample data).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: GITHUB_TOKEN is not set, skipping. Cards will render with sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) {
    throw new Error(`GitHub GraphQL ${res.status}: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data;
}

const login = config.username;

// 1. Profile totals, last-year calendar and the list of contribution years.
const base = await gql(
  `query($login: String!) {
    user(login: $login) {
      login name createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel weekday } }
        }
      }
    }
  }`,
  { login },
);
const user = base.user;
if (!user) throw new Error(`User ${login} not found`);

// 2. Every contribution year: commit totals and calendars (for all-time totals and streaks).
const years = user.contributionsCollection.contributionYears;
let totalCommits = 0;
const allDays = new Map();
for (const year of years) {
  const from = `${year}-01-01T00:00:00Z`;
  const to = `${year}-12-31T23:59:59Z`;
  const d = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          restrictedContributionsCount
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login, from, to },
  );
  const cc = d.user.contributionsCollection;
  totalCommits += cc.totalCommitContributions;
  for (const w of cc.contributionCalendar.weeks)
    for (const day of w.contributionDays) allDays.set(day.date, day.contributionCount);
}

// 3. Owned public repositories (not forks): stars and language sizes.
const repos = [];
let cursor = null;
do {
  const d = await gql(
    `query($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
          pageInfo { hasNextPage endCursor }
          nodes {
            name url description stargazerCount forkCount
            primaryLanguage { name color }
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name color } }
            }
          }
        }
      }
    }`,
    { login, cursor },
  );
  const page = d.user.repositories;
  repos.push(...page.nodes);
  cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (cursor);

const languages = {};
for (const r of repos)
  for (const e of r.languages.edges) {
    languages[e.node.name] ??= { size: 0, color: e.node.color };
    languages[e.node.name].size += e.size;
  }

const out = {
  fetchedAt: new Date().toISOString(),
  login: user.login,
  name: user.name,
  createdAt: user.createdAt,
  followers: user.followers.totalCount,
  stats: {
    commits: totalCommits,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    repos: user.repositories.totalCount,
  },
  calendar: {
    totalContributions: user.contributionsCollection.contributionCalendar.totalContributions,
    weeks: user.contributionsCollection.contributionCalendar.weeks.map((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, weekday: d.weekday })),
    ),
  },
  allDays: [...allDays.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
  languages,
  repos: repos.map((r) => ({
    name: r.name,
    url: r.url,
    description: r.description,
    stars: r.stargazerCount,
    forks: r.forkCount,
    language: r.primaryLanguage?.name ?? null,
    languageColor: r.primaryLanguage?.color ?? null,
  })),
};

await mkdir(join(here, 'data'), { recursive: true });
await writeFile(join(here, 'data', 'github.json'), JSON.stringify(out, null, 2));
console.log(
  `fetch: saved ${out.repos.length} repos, ${out.allDays.length} days, ${out.stats.commits} commits to profile/data/github.json`,
);
