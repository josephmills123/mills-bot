# Combined Mills upgrade: integration boundary

This branch is the staging area for both supplied upgrade packages.

## Package A — advanced Telegram operator and control plane

The larger archive is a separate Node Telegram bot plus a Next.js/Postgres control plane. It contains a durable task engine, companion gateway, local PC/Android companion, task and device APIs, preview hosting, audit pages, and a download/package endpoint.

Do not start its `bot/start.js` beside the existing Mills Telegram poller: that would create a competing poller for the same token. Do not point its webhook at production until its database schema, routes, secrets, and hosting are reviewed. Its companion is the part that can eventually bridge the current controller to real user devices; GitHub-hosted runners/emulators are not the user's physical devices.

## Package B — Mills Studio v2 overlay

The smaller archive is an overlay for the current `mills-bot` repository. It adds explicit Windows/Android routing, Android visible-control inspection, checkpoints/history, follow-without-resubmit, improved cancellation, and a long-job playbook.

Installer issue found during review: `upgrade/install.py` applies the `submit_task` replacement to the `upgrade-runtime.py` string even though the anchor exists in `runtime-overrides/device_tools.js`. As supplied, the installer stops with an unexpected-upstream-version error. The replacement must target the device runtime source before the patch can be considered installable.

## Integration sequence

1. Apply and test the corrected Studio v2 overlay in this branch.
2. Port the advanced package's task journal and companion protocol behind the existing Mills controller, preserving the current Telegram identity, model/provider configuration, skills, memory, and session workflow.
3. Keep the Next.js/Postgres control plane as an optional separately deployed service; do not replace the current bot runtime or production web app.
4. Run source validation, existing regression tests, both worker smoke checks, and Telegram staging tests before any production rollout.

## Current status

This document records the integration boundary and the installer defect. It is not a claim that either package has been deployed or that physical-device control has been verified.