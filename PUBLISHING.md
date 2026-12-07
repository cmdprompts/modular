# Reviewing and publishing Modular updates

This repository includes a VS Code task for publishing only changes you have reviewed and approved. It does not stage files automatically.

## Before using the task

The local branch is `main` and it tracks `origin/main`. The Cloudflare Pages Production branch is configured in your Cloudflare account, so the Git repository alone cannot confirm it. Check **Workers & Pages → modular → Settings → Build → Branch control → Production branch** before running the task. The task asks for that branch and stops if it does not match the branch currently open in VS Code.

## Publish an update

1. Open **Source Control** in VS Code and review the changes. Stage only the files you want included; staged changes are the exact files the task will consider.
2. Press **Ctrl+Shift+P**, choose **Tasks: Run Task**, then choose **Modular: review, test, approve and push**.
3. Enter the Production branch shown in Cloudflare and a short commit message.
4. The task checks that there are no other unstaged or untracked files, scans staged paths and added text for common secret patterns, confirms the local branch matches GitHub, then runs ESLint and a production build.
5. It opens a local production preview at `http://127.0.0.1:4173/`. Review the staged diff in Source Control and test the preview.
6. A Yes/No dialog shows the staged files and change summary. Click **Yes** only after you approve those exact changes and have tested the preview. The task then makes one normal commit and pushes without force.
7. The task fetches the remote branch and confirms your commit is present there. If any check fails or you click **No**, it stops without pushing. If a push is rejected, the local commit is left intact for review; the task does not reset or delete it.

The task refuses to run if there are unstaged or untracked files, if the branch is out of sync with GitHub, if lint/build fails, or if likely environment, credential, private-key, generated-build, or binary files are staged. Its secret scan catches common patterns but cannot recognize every possible secret, so inspect the full diff before approving. `.env` and `.env.*` are ignored by Git and are also blocked by the task.

## How deployment works

After the approved commit reaches the GitHub branch configured as Cloudflare Pages' Production branch, Cloudflare starts the linked build and publishes the new site if that build succeeds. The task does not change Cloudflare or GitHub settings. If Cloudflare's Production branch is not `main`, enter the branch Cloudflare shows; the task will stop unless VS Code is on that branch.
