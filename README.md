# agent-proxy

A small service that sits between agents, such as Claude, and the apps you use. **[`permissions.ts`](permissions.ts)** is the outer limit for every agent. A private page of your own divides that up: which agents may connect, and what each one may do. An agent sees only its own actions, and never an app's key.

Each app is its own module. The first two are [solidtime](https://www.solidtime.io) and GitHub. solidtime's own keys can't be limited: every key can do everything your account can, including deleting.

## What agents can do

Read [`permissions.ts`](permissions.ts). It has a switch for every action, sorted by what the action is about: time, projects, invoices, commits and so on. Inside that, reading comes first, and each further level is allowed separately:

| Level | What its actions do |
|---|---|
| `read` | Only look |
| `write` | Add or change something |
| `delete` | Delete or remove something, for good |
| `share` | Reach other people, or make a link that works without signing in |
| `admin` | Manage the account, the team, the settings or the plan |

Next to a switch, words in capitals such as OTHERS, PRIVATE, CODE, MONEY or PERMANENT say what to think about before you allow it.

As it starts, these are on and everything else is off:

- **solidtime:** your own time entries, totals and running timer; projects, clients, tasks and tags; invoices without addresses, tax numbers, bank details or notes; time zone and currency; making a draft invoice, for you to check and send.
- **GitHub:** your own commits, with repository, branch, time and message.

solidtime's switches cover everything its key can do, except:

- **Making a new solidtime key.** The answer would hold a key without any limits.
- **Deleting your account or the organization.** solidtime asks for your password, which an agent must never have.
- **Uploading a profile picture or a logo.**

GitHub's switches cover what a read-only token can show about a repository: branches, files, everyone's commits and who works on it. Downloads of whole repositories, Git's raw objects and GitHub's statistics have no switch.

## Your page

The page has an address of its own, and only you can open it. It shows each connection, what it can reach, and what it used or was refused.

- **It can't go past `permissions.ts`.** Anything off in the code shows as locked. When you allow an action in the code later, it starts off for every connection. When you stop allowing one, every connection forgets it.
- **A new connection starts with nothing.** Claude, connected before the page existed, keeps what it could do then.
- **Turning something on, or adding a connection, needs your passkey.** The passkey answers for that exact change, once. Taking access away, or revoking, needs no passkey.
- **A change counts from the agent's next request.**
- **Reading is the base.** On the page, switching on a further level switches reading on too. Reading that shows code, private details, keys or other people is never part of the main switch: you pick it yourself.
- **Activity** keeps the action and how it ended for 90 days, never what was read or written.

### How agents are told apart

- **Claude** signs in with your GitHub. You then choose which connection it is, and that is stored inside the sign-in.
- **Any other agent** sends a key you made on the page, as `Authorization: Bearer ap_...`, to ADDRESS followed by `/mcp`. The page shows a key once. Only its fingerprint is kept.

### Why an agent can't open or use your page

- Your page and the agents' address never answer for each other. The agents' address has no way to change settings, and an agent's key or sign-in means nothing on your page.
- Cloudflare Access asks who you are before a request arrives, and the page checks Access's signed note again itself. If Access is off or a setting is missing, the page stays closed.
- If an agent drives a browser where you are signed in, it could look at the page and take access away. It can't give any, because that needs your touch on the passkey.

It doesn't stop someone who can change the Worker or its secrets in Cloudflare.

## How a change goes live

1. Someone changes a file, and the change lands on the main branch.
2. GitHub runs the checks and writes a summary. A permissions change is at the top, as a table of what is allowed now and after. New switches that are off are folded in below it.
3. **You approve it**, on the web or in the GitHub app on your phone. Nothing reaches Cloudflare before that.

To change a limit for everyone, edit `permissions.ts` on GitHub, then approve. To change what one agent may do, use your page.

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
5. **Your sign-in.** On GitHub: your profile picture > Settings > Developer settings > OAuth Apps > New. Homepage URL is ADDRESS, callback URL is ADDRESS followed by `/callback`. Generate a client secret.
6. **The solidtime key.** In solidtime: Profile Settings > Create API Token.
7. **The GitHub token**, to read your commits. This is separate from the sign-in in step 5. On GitHub: your profile picture > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token.
   - Resource owner: your own account.
   - Repository access: Only select repositories, and pick them.
   - Permissions: Repository permissions > Contents > Read-only. GitHub adds Metadata by itself. Nothing else. The switches need no more than this.
   - Expiration: your choice. When it ends, make a new one and replace the secret.

   For an organization's repositories, make a second token with the organization as the resource owner. The organization may have to approve it. This works only if you're a member, not an outside collaborator.
8. **The keys go in Cloudflare.** Workers & Pages > agent-proxy > Settings > Variables and Secrets. Add these, each with the type Secret. Deployments keep them.
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, from step 5
   - `SOLIDTIME_API_TOKEN`, from step 6
   - `GITHUB_COMMITS_TOKEN`, from step 7
   - `GITHUB_ORG_COMMITS_TOKEN`, only if you made the second token
9. **Claude.** On the web: Customize > Connectors > Add > Add custom connector, with ADDRESS followed by `/mcp`. Choose OAuth, and Automatic registration (DCR) if asked. Then sign in with GitHub, and choose which connection this is.
10. **Access, for your page.** In Cloudflare, open Zero Trust. The first time, it asks for a team name and a plan: the Free plan is enough, though Cloudflare still asks for payment details. Pick an address for the page, such as `agents.` and your domain. It is called PAGE below, without `https://`.
    - Access controls > Applications > Create new application > Self-hosted and private > Add public hostname: PAGE, with no path.
    - Policy: action Allow, include Emails, and your own email address only.
    - Login methods: only Cloudflare, or only GitHub. Leave out One-time PIN, because an agent that reads your mail could read the PIN.
    - Then copy the application's Audience (AUD) tag, and your team domain, which ends in `.cloudflareaccess.com`.
    - Don't use "Protect this Worker behind Access" on the Worker itself. It would cover the agents' address too and lock them out.
11. **The page's settings.** Workers & Pages > agent-proxy > Settings > Variables and Secrets, each with the type Secret:
    - `PANEL_HOST`: PAGE
    - `PANEL_EMAIL`: the email address in the policy. It must be the one you sign in with there.
    - `ACCESS_TEAM`: the team domain
    - `ACCESS_AUD`: the AUD tag
    - `PANEL_SETUP_CODE`: at least 20 random characters, from a password manager
12. **The page's address.** On the same Worker: Domains & Routes > Add > Custom Domain: PAGE.
13. **Your passkey.** Open PAGE, sign in, and enter the setup code. Then delete `PANEL_SETUP_CODE` in Cloudflare. If you ever lose the passkey, put a new code there and add another.
14. **A smaller token.** Do this last. Make a new token with the role Editor on the agent-proxy Worker only, put it in `CLOUDFLARE_API_TOKEN` in place of the first one, and delete the first one. It can update this Worker and nothing else in the account. The first token had to be wider, because creating a Worker needs more. The database behind your page is part of the Worker, so it needs no permission of its own.

## Add an app

1. Write `src/apps/<app>.ts` like [`github.ts`](src/apps/github.ts), or a folder like [`solidtime`](src/apps/solidtime): its address, the name of its secret, and each action with its area, its level, its warnings and the exact routes it may call.
2. List it in [`src/apps/index.ts`](src/apps/index.ts) and add its section to `permissions.ts`. The checks fail if the two don't match, warnings included.
3. Add its key as a Cloudflare secret.

A module never holds a key, and can't reach another app's.

## Turn it off

One agent: revoke it on your page. One app: set `enabled: false` and approve, or revoke its key in the app, which works at once. Everything: delete the Worker in Cloudflare.

## Good to know

- One GitHub account can sign agents in, set in `permissions.ts` and checked on every call. Sign-ins go only to Claude's own address.
- Cloudflare's Logs tab shows which operation ran and whether it was refused, never the contents.
- Turning on an action for the first time? Try it once together with the agent on something that doesn't matter. The requests follow solidtime's published API client, and the tests never contact the real apps.
- solidtime lets an owner change anyone's time. So before the proxy changes or deletes your own time, it checks that every entry is yours. The team's time has switches of its own.
- Changing an hourly rate in solidtime also changes the amounts on past time. Those switches are separate and say MONEY.
- A draft invoice made here has no tax, discount or bank details: add those in solidtime before you send it. If solidtime doesn't mark it as a draft, the answer says so.
- GitHub has no permission for reading commits only. Contents (read) also lets the token itself read the code in the repositories you pick, and any token can read public repositories. With only your commits switched on, the proxy asks for neither: it sends four fixed questions, and none of them asks for code or file names. Your public repositories may show up even if you didn't pick them. If you switch on reading files or commits, that also works for anyone's public repository.
- Commits are found through your GitHub account, on branches that still exist. Commits made with an email address that isn't linked to your account, or left on a deleted branch, don't show.
- To work on it: `npm install`, `npm test`, `npm run typecheck`. The tests never contact the real apps.
