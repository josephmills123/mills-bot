"use strict";

// Safe connectivity test adapter. It does not execute commands or touch device data.
module.exports.execute = async function execute(task, context) {
  context.setProgress(10, "Example adapter received the task");
  await context.checkpoint("example-adapter-started", {
    task_id: task.id,
    agent: task.agent,
    title: task.title
  });
  context.setProgress(90, "Example adapter is returning a test result");
  return {
    ok: true,
    adapter: "mills-example",
    task_id: task.id,
    received_payload: task.payload ?? null
  };
};
