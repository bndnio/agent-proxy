# agent-proxy

A small service that sits between agents, such as Claude, and the apps you use. An agent can do only what **[`permissions.ts`](permissions.ts)** allows, and never sees an app's key.

Each app is its own module. The first two are [solidtime](https://www.solidtime.io) and GitHub. solidtime's own keys can't be limited: every key can do everything your account can, including deleting.

## What agents can do

Read [`permissions.ts`](permissions.ts). Each app has one section, split into looking (`read`) and changing (`change`). As it starts:

| solidtime | |
|---|---|
| Your own time entries, totals and running timer | allowed |
| Projects with rates, clients, tasks, tags, time zone, currency | allowed |
| Invoices, without addresses, tax numbers, bank details or notes | allowed |
| Add a time entry | refused |
| Make a draft invoice, for you to check and send | allowed |

| GitHub | |
|---|---|
| Your own commits: repository, branch, time and message | allowed |

Anything else has no code here and can't be done. In solidtime that means deleting, keys, members, settings, imports, exports, and sending or changing invoices.

## How a change goes live

1. Someone changes a file, and the change lands on the main branch.
2. GitHub runs the checks and writes a summary. A permissions change is at the top, as a table of what is allowed now and after.
3. **You approve it**, on the web or in the GitHub app on your phone. Nothing reaches Cloudflare before that.

To change a limit, edit `permissions.ts` on GitHub, then approve.

### Why an agent can't skip your approval

- The approval is a setting of the `production` environment on GitHub, not a file here, so a push can't remove it.
- The Cloudflare token is a secret of that environment. GitHub gives it to no job before you approve, even if the workflow file was changed.
- The Claude GitHub app has no permission to approve deployments or to change environments or secrets (checked against Anthropic's list on December 28, 2026). GitHub asks you first if the app ever wants more.

It does not stop:

- **A change you approve without reading.** Look at GitHub's own comparison, linked in the summary, for anything besides `permissions.ts`.
- **An agent that uses a browser where you are signed in to GitHub or Cloudflare**, or that has a personal access token of yours. It acts as you.

Two things would break it: making this repository private (GitHub's paid personal plans don't offer required reviewers on private repositories either), and connecting it to Cloudflare's own Git builds, which deploy without asking.

## Set it up

Do these in order. Step 1 comes first because without it nothing waits for you.

1. **The approval.** In this repository: Settings > Environments > New environment, named `production`.
   - Required reviewers: tick it and add yourself.
   - Prevent self-review: leave it off. Pushes from Claude count as yours, so you couldn't approve them.
   - Allow administrators to bypass: turn it off.
   - Press **Save protection rules**. These settings are lost without it.
   - Deployment branches: Selected branches, `main`.

   Every run checks these settings (`approval-is-on`) and stops if one is missing.
2. **The Cloudflare token.** In Cloudflare: Manage account > Account API tokens > Create Token, with "Edit Cloudflare Workers", for one account only. Then in this repository: Settings > Environments > production > Environment secrets. Add two, with exactly these names (not as variables, and not as repository secrets):
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
3. **First deployment.** In Actions, open the waiting run, read it and approve. It creates the Worker, which has no address yet.
4. **The address.** In Cloudflare: Workers & Pages > agent-proxy > Settings > Domains & Routes > Add > Custom Domain. The domain must already be in this Cloudflare account. It is called ADDRESS below, starting with `https://`. Deployments leave it as it is.
5. **A smaller token.** Make a new token with the role Editor on the agent-proxy Worker only, put it in `CLOUDFLARE_API_TOKEN` in place of the first one, and delete the first one. It can update this Worker and nothing else in the account. The first token had to be wider, because creating a Worker needs more.
6. **Your sign-in.** On GitHub: your profile picture > Settings > Developer settings > OAuth Apps > New. Homepage URL is ADDRESS, callback URL is ADDRESS followed by `/callback`. Generate a client secret.
7. **The solidtime key.** In solidtime: Profile Settings > Create API Token.
8. **The GitHub token**, to read your commits. This is separate from the sign-in in step 6. On GitHub: your profile picture > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token.
   - Resource owner: your own account.
   - Repository access: Only select repositories, and pick them.
   - Permissions: Repository permissions > Contents > Read-only. GitHub adds Metadata by itself. Nothing else.
   - Expiration: your choice. When it ends, make a new one and replace the secret.

   For an organization's repositories, make a second token with the organization as the resource owner. The organization may have to approve it. This works only if you're a member, not an outside collaborator.
9. **The keys go in Cloudflare.** Workers & Pages > agent-proxy > Settings > Variables and Secrets. Add these, each with the type Secret. Deployments keep them.
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, from step 6
   - `SOLIDTIME_API_TOKEN`, from step 7
   - `GITHUB_COMMITS_TOKEN`, from step 8
   - `GITHUB_ORG_COMMITS_TOKEN`, only if you made the second token
10. **Claude.** On the web: Customize > Connectors > Add > Add custom connector, with ADDRESS followed by `/mcp`. Choose OAuth, and Automatic registration (DCR) if asked. Then sign in with GitHub.

## Add an app

1. Write `src/apps/<app>.ts` like [`solidtime.ts`](src/apps/solidtime.ts): its address, the name of its secret, and each operation with the exact routes it may call.
2. List it in [`src/apps/index.ts`](src/apps/index.ts) and add its section to `permissions.ts`. The checks fail if the two don't match.
3. Add its key as a Cloudflare secret.

A module never holds a key, and can't reach another app's.

## Turn it off

One app: set `enabled: false` and approve, or revoke its key in the app, which works at once. Everything: delete the Worker in Cloudflare.

## Good to know

- One GitHub account can sign in, set in `permissions.ts` and checked on every call. Sign-ins go only to Claude's own address.
- Cloudflare's Logs tab shows which operation ran and whether it was refused, never the contents.
- solidtime's invoices are part of its hosted product. The addresses used here come from solidtime's published API client and have not been tried on a real account. A draft invoice made here has no tax, discount or bank details: add those in solidtime before you send it. If solidtime doesn't mark it as a draft, the answer says so.
- GitHub has no permission for reading commits only. Contents (read) also lets the token itself read the code in the repositories you pick, and any token can read public repositories. The proxy asks for neither: it sends three fixed questions, and none of them asks for code or file names. Your public repositories may show up even if you didn't pick them.
- Commits are found through your GitHub account, on branches that still exist. Commits made with an email address that isn't linked to your account, or left on a deleted branch, don't show.
- To work on it: `npm install`, `npm test`, `npm run typecheck`. The tests never contact the real apps.
