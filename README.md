# agent-proxy

A small proxy that sits between agents, such as Claude, and the services you use. Each service has a `permissions.ts`, which is the outer limit for every agent. A private page of your own divides that up: which agents may connect, and what each one may do. An agent sees only its own actions, and never a service's key.

Each service has a folder of its own. The first ones are [solidtime](https://www.solidtime.io) and GitHub. solidtime's own keys can't be limited: every key can do everything your account can, including deleting.

## What is where

```
src/
  services/          what agents can use, one folder for each service
    solidtime/         permissions.ts, then a file for each area: time.ts, invoices.ts, ...
    github/            the same, for your own GitHub account
    github_org/        the same, for one GitHub organization. Uses the code in github/
    index.ts           the list of services
    service.ts         what every service has to look like
  gate/              checks every call against the permissions, then sends it with the key
  agents/            how agents connect: signing in, keys, and the tools they see
  panel/             your page, its sign-in, and how a passkey is checked
  store/             what is remembered: connections, activity, sessions, passkeys
  shared/            small things that several of these use
  owner.ts           who may sign in, and where sign-ins may go
  env.ts             the storage and secrets that Cloudflare gives it
  index.ts           where every request arrives
test/                the same folders
scripts/             the checks and the summary before you approve
```

To find an action, take its service and its area. The switch for `solidtime_list_invoices` is in [`services/solidtime/permissions.ts`](src/services/solidtime/permissions.ts) under `invoices`, and its code is in [`services/solidtime/invoices.ts`](src/services/solidtime/invoices.ts).

A call goes through `index.ts`, `agents/`, `gate/` and the service, in that order.

## What agents can do

Read the permissions of [solidtime](src/services/solidtime/permissions.ts), [GitHub](src/services/github/permissions.ts) and the [GitHub organization](src/services/github_org/permissions.ts). Each has a switch for every action, sorted by what the action is about: time, projects, invoices, commits and so on. Inside that, reading comes first, and each further level is allowed separately:

| Level | What its actions do |
|---|---|
| `read` | Only look |
| `write` | Add or change something |
| `delete` | Delete or remove something, for good |
| `share` | Reach other people, or make a link that works without signing in |
| `admin` | Manage the account, the team, the settings or the plan |

Next to a switch, words in capitals such as OTHERS, PRIVATE, CODE, MONEY or PERMANENT say what to think about before you allow it. Each file explains the ones it uses.

As it starts, these are on and everything else is off:

- **solidtime:** your own time entries, totals and running timer; projects, clients, tasks and tags; invoices without addresses, tax numbers, bank details or notes; time zone and currency; adding a finished time entry of your own; making a draft invoice, for you to check and send.
- **GitHub:** your own commits, with repository, branch, time and message.

solidtime's switches cover everything its key can do, except:

- **Making a new solidtime key.** The answer would hold a key without any limits.
- **Deleting your account or the organization.** solidtime asks for your password, which an agent must never have.
- **Uploading a profile picture or a logo.**

GitHub's switches cover what a read-only token can show about a repository: branches, files, everyone's commits and who works on it. Downloads of whole repositories, Git's raw objects and GitHub's statistics have no switch.

## Your page

It is at ADDRESS followed by `/panel`. You sign in with the same GitHub app as agents do, and only your account gets in. The agents are in the sidebar. Each has a table with one row per function: a switch for reading, and buttons for what goes beyond it. Open a row to pick single actions. Activity shows what each agent used or was refused.

- **It can't go past the permissions in the code.** Anything off in the code is locked, and folded away until you choose Show. When you allow an action in the code later, it starts off for every connection. When you stop allowing one, every connection forgets it.
- **A new connection starts with nothing.** Claude, connected before the page existed, keeps what it could do then.
- **Turning something on, or adding a connection, needs your passkey.** The passkey answers for that exact change, once. Taking access away, or revoking, needs no passkey.
- **A change counts from the agent's next request.**
- **Reading is the base.** On the page, switching on a further level switches reading on too. Reading that shows code, private details, keys or other people is never part of the main switch: you pick it yourself.
- **Activity** keeps the action and how it ended for 90 days, never what was read or written.

### How agents are told apart

- **Claude** signs in with your GitHub. You then choose which connection it is, and that is stored inside the sign-in.
- **Any other agent** sends a key you made on the page, as `Authorization: Bearer ap_...`, to ADDRESS followed by `/mcp`. The page shows a key once. Only its fingerprint is kept.

### Why an agent can't open or use your page

- The page has a sign-in of its own. An agent's key, token or sign-in is never looked at there, and the page's session opens nothing for agents.
- The session is a cookie that the browser sends only to `/panel`, and never from another site. It ends after an hour without use, and after twelve in any case.
- Changes are taken only from the page itself, not from another site open in the same browser.
- **Your GitHub sign-in alone can't give an agent more.** Someone who has it, or an agent driving a browser where you are signed in to GitHub, could look at the page, switch things off and revoke connections. They could also connect a Claude as a connection you already have, with the access it has now. Switching something on, making a key and removing a passkey need your passkey. Adding a passkey needs a setup code from Cloudflare.

It doesn't stop someone who can change the Worker or its secrets in Cloudflare.

## How a change goes live

1. Someone changes a file, and the change lands on the main branch.
2. GitHub runs the checks and writes a summary. A permissions change in any service is at the top, as a table of what is allowed now and after. New switches that are off are folded in below it.
3. **You approve it**, on the web or in the GitHub app on your phone. Nothing reaches Cloudflare before that.

To change a limit for everyone, edit that service's `permissions.ts` on GitHub, then approve. To change what one agent may do, use your page.

### Why an agent can't skip your approval

- The approval is a setting of the `production` environment on GitHub, not a file here, so a push can't remove it.
- The Cloudflare token is a secret of that environment. GitHub gives it to no job before you approve, even if the workflow file was changed.
- The Claude GitHub app has no permission to approve deployments or to change environments or secrets (checked against Anthropic's list on December 28, 2026). GitHub asks you first if the app ever wants more.

It does not stop:

- **A change you approve without reading.** Look at GitHub's own comparison, linked in the summary, for anything besides a `permissions.ts`.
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
10. **Your page.** In Cloudflare, add one more Secret in the same place as in step 8: `PANEL_SETUP_CODE`, with at least 20 random characters from a password manager.
    - Open ADDRESS followed by `/panel`, sign in with GitHub, enter the code and add your passkey.
    - Then delete `PANEL_SETUP_CODE` in Cloudflare. If you ever lose the passkey, put a new code there and add another.
11. **A smaller token.** Do this last. Make a new token with the role Editor on the agent-proxy Worker only, put it in `CLOUDFLARE_API_TOKEN` in place of the first one, and delete the first one. It can update this Worker and nothing else in the account. The first token had to be wider, because creating a Worker needs more. The database behind your page is part of the Worker, so it needs no permission of its own.

## Add a service

1. Make a folder in `src/services` with the service's short name. Tools start with that name too.
   - `permissions.ts`: a switch for each action, by area and level. Copy the top of [another one](src/services/github/permissions.ts).
   - A file for each area, such as [`people.ts`](src/services/github/people.ts): each action with its level, its warnings and the exact routes it may call.
   - [`index.ts`](src/services/github/index.ts): its address, the name of its secret, and its areas.
2. List it in [`src/services/index.ts`](src/services/index.ts). The checks fail if a folder isn't listed, or if its permissions don't match its code, warnings included.
3. Add its key as a Cloudflare secret.

A service's code never holds a key, and can't reach another service.

## Turn it off

One agent: revoke it on your page. One service: set `enabled: false` in its `permissions.ts` and approve, or revoke its key in the service itself, which works at once. Everything: delete the Worker in Cloudflare.

## Good to know

- One GitHub account can sign agents in, set in [`src/owner.ts`](src/owner.ts) and checked on every call. Sign-ins go only to Claude's own address.
- Cloudflare's Logs tab shows which operation ran and whether it was refused, never the contents.
- Turning on an action for the first time? Try it once together with the agent on something that doesn't matter. The requests follow solidtime's published API client, and the tests never contact the real services.
- solidtime lets an owner change anyone's time. So before the proxy changes or deletes your own time, it checks that every entry is yours. The team's time has switches of its own.
- Changing an hourly rate in solidtime also changes the amounts on past time. Those switches are separate and say MONEY.
- A draft invoice made here has no tax, discount or bank details: add those in solidtime before you send it. If solidtime doesn't mark it as a draft, the answer says so.
- GitHub has no permission for reading commits only. Contents (read) also lets the token itself read the code in the repositories you pick, and any token can read public repositories. With only your commits switched on, the proxy asks for neither: it sends four fixed questions, and none of them asks for code or file names. Your public repositories may show up even if you didn't pick them. If you switch on reading files or commits, that also works for anyone's public repository.
- Commits are found through your GitHub account, on branches that still exist. Commits made with an email address that isn't linked to your account, or left on a deleted branch, don't show.
- To work on it: `npm install`, `npm test`, `npm run typecheck`. The tests never contact the real services.
