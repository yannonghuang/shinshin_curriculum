require("dotenv").config();

const express = require("express");
const cors = require("cors");
const app = express();

// exposedHeaders: without this, a browser's JS can't read a custom response
// header cross-origin even though the response itself carries it -- needed
// so the frontend can pick up the renewed token authJwt.js#verifyToken
// reissues on every authenticated request, and the "your session actually
// expired" signal authJwt.js#attachUserIfPresent sets on an otherwise-
// successful soft-auth request (see either's own comment).
app.use(cors({ exposedHeaders: ["x-access-token", "x-session-expired"] }));

// parse requests of content-type - application/json
app.use(express.json({ limit: "25mb" }));

// parse requests of content-type - application/x-www-form-urlencoded
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

// req.lang + English response messages for X-Lang: en requests (app/i18n).
app.use(require("./app/middleware/lang"));

const db = require("./app/models");

// Schema is owned by sequelize-cli migrations now (run by
// docker-entrypoint.sh before this process starts) -- sync() would fight
// them by auto-creating tables outside migration tracking. Just verify the
// connection actually works, failing fast the same way sync() incidentally
// did.
db.sequelize
  .authenticate()
  .then(() => {
    console.log("Database connection established.");
  })
  .catch((err) => {
    console.error("Failed to connect to database:", err.message);
  });

// simple route
app.get("/", (req, res) => {
  res.json({ message: "乡土课程项目实施与案例分享系统（AI智能体）API" });
});

require("./app/routes/auth.routes")(app);
require("./app/routes/plan.routes")(app);
require("./app/routes/artifact.routes")(app);
require("./app/routes/folder.routes")(app);
require("./app/routes/review.routes")(app);
require("./app/routes/template.routes")(app);
require("./app/routes/material-topic.routes")(app);
require("./app/routes/material-folder.routes")(app);
require("./app/routes/material-artifact.routes")(app);
require("./app/routes/chat.routes")(app);
require("./app/routes/teacher-manual.routes")(app);
require("./app/routes/ai-review.routes")(app);
require("./app/routes/dashboard.routes")(app);
require("./app/routes/build-info.routes")(app);
require("./app/routes/book-recommendation.routes")(app);
require("./app/routes/teacher-share.routes")(app);
require("./app/routes/project.routes")(app);
require("./app/routes/school.routes")(app);

// 欣欣小助手's action layer discovers the API from the live router (lazily, on
// first use) -- must come after every route above is registered.
require("./app/services/copilotRouteRegistry").attachApp(app);

// Note: no static frontend serving / catch-all here — the frontend is being
// built separately and its build output path doesn't exist yet.

// Daily sweep of chat conversations past their retention window (see
// chatRetention.js) -- a plain in-process interval, not a cron job or
// external scheduler, since nothing else in this app runs on a schedule and
// one sweep a day doesn't justify a new deployment piece. Runs once shortly
// after startup too (nodemon/container restarts are frequent in dev, and a
// freshly-started prod container shouldn't have to wait a full day for its
// first sweep), delayed a few seconds so it isn't racing the DB connection
// check above.
const chatRetention = require("./app/services/chatRetention");
const CHAT_RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const runChatRetentionSweep = () => {
  chatRetention
    .purgeStaleConversations()
    .then((deletedCount) => {
      if (deletedCount > 0) console.log(`Chat retention sweep: purged ${deletedCount} conversation(s).`);
    })
    .catch((err) => console.error("Chat retention sweep failed:", err.message));
  chatRetention
    .purgeOrphanAttachments()
    .then((deletedCount) => {
      if (deletedCount > 0) console.log(`Chat retention sweep: purged ${deletedCount} unsent attachment(s).`);
    })
    .catch((err) => console.error("Chat attachment sweep failed:", err.message));
  // Plans past their 回收站 window -- same daily cadence, see planTrash.js.
  require("./app/services/planTrash")
    .purgeExpired()
    .then((purgedCount) => {
      if (purgedCount > 0) console.log(`Plan trash sweep: purged ${purgedCount} plan(s).`);
    })
    .catch((err) => console.error("Plan trash sweep failed:", err.message));
};
setTimeout(runChatRetentionSweep, 10 * 1000);
setInterval(runChatRetentionSweep, CHAT_RETENTION_SWEEP_INTERVAL_MS);

// 欣欣小助手's automatic memory (copilotMemoryExtractor.js): every few
// minutes, review conversations that have gone quiet for things worth
// remembering about their user. Same in-process interval approach as above.
const COPILOT_MEMORY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const runCopilotMemorySweep = () => {
  require("./app/services/copilotMemoryExtractor")
    .sweep()
    .then(({ reviewed, added }) => {
      if (added > 0) console.log(`Copilot memory sweep: reviewed ${reviewed} conversation(s), remembered ${added} new item(s).`);
    })
    .catch((err) => console.error("Copilot memory sweep failed:", err.message));
};
setTimeout(runCopilotMemorySweep, 60 * 1000);
setInterval(runCopilotMemorySweep, COPILOT_MEMORY_SWEEP_INTERVAL_MS);

// Background 欣欣小助手 turns live in this process (chatTasks.js) -- any still
// marked running/queued were cut off by this restart; say so, with 重试.
require("./app/services/chatTasks")
  .markInterruptedOnStartup()
  .then((count) => {
    if (count > 0) console.log(`Marked ${count} interrupted 欣欣小助手 task(s) from before this restart.`);
  })
  .catch((err) => console.error("Marking interrupted chat tasks failed:", err.message));

// Keeps the published 教师使用手册 (the copy 欣欣小助手 actually reads, via the
// knowledge base) in step with the manual text shipped in this build --
// otherwise it only updated when an admin remembered to republish after a
// deploy. A no-op when nothing changed; see teacherManualPublish.js. Delayed
// past the retention sweep so startup isn't doing both at once.
setTimeout(() => {
  require("./app/services/teacherManualPublish")
    .syncPublishedTeacherManual()
    .then((r) => {
      if (r.updated) console.log("Teacher manual changed since last publish -- republished to 学习资源库 and the knowledge base.");
    })
    .catch((err) => console.error("Teacher manual sync failed:", err.message));
}, 30 * 1000);

// 全部乡土课程's 语义搜索 index (planSearch.js): the first pass after a
// restart checks every plan (embedding only fields whose text changed),
// later passes only plans updated since. Saves also request a pass; this
// interval catches every other writer (欣欣小助手, migrations, uploads).
const PLAN_SEARCH_SYNC_INTERVAL_MS = 10 * 60 * 1000;
const runPlanSearchSync = () => {
  require("./app/services/planSearch")
    .syncIndex({ log: console.log })
    .catch((err) => console.error("Plan search index sync failed:", err.message));
};
setTimeout(runPlanSearchSync, 90 * 1000);
setInterval(runPlanSearchSync, PLAN_SEARCH_SYNC_INTERVAL_MS);

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}.`);
});

module.exports = app;
