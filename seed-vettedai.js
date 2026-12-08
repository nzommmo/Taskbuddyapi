import "dotenv/config"; // must stay first so DB_PATH is loaded
import db from "./db.js";

const ORG = { name: "VettedAI", role: "Growth Team", color: "#b8c9f2" };
const PROJECT = "Recruiters Ring";

// Dates are each card's completion date. Hours are 0 because the cards don't record time.
// Edit the numbers below, then run the script (or fix them later in the Tasks page).
const tasks = [
  {
    date: "2026-11-02",
    title: "Recruiters Ring Zoho Leads Integration",
    hours: 0,
    description:
      "Integrated the website registration system with Zoho CRM via OAuth 2.0 and the CRM API v8. A registration marked Going triggers lead creation in the Leads module, with field mapping, tagging and custom views.",
    outcome: "Every confirmed attendee now lands in Zoho CRM automatically, with no manual transfer.",
  },
  {
    date: "2026-10-31",
    title: "Recruiters Ring Vol 8 - Post Event content",
    hours: 0,
    description:
      "Produced newsletter editions 1-4 and their blog posts, plus the post content received from Clarence.",
    outcome: "Four newsletter editions and blogs delivered from the Vol 8 event content.",
  },
  {
    date: "2026-10-30",
    title: "Recruiters Ring Vol. 10 - Communication Plan and Campaign Execution",
    hours: 0,
    description:
      "Built the communication plan across the event lifecycle: 10-email campaign sequence, four-week WhatsApp sequence, Going reminders, and post-event follow-ups. Scheduled in Zoho Campaigns and Twilio WhatsApp with UTM tracking.",
    outcome: "Multi-channel campaign (email + WhatsApp) executed with trackable registration links.",
  },
  {
    date: "2026-10-30",
    title: "Recruiters Ring Vol 10 (29 Oct) - Event preparation and promotion",
    hours: 0,
    description:
      "Landing page, speaker identification and briefs, speaker spotlight posters, social promotion (LinkedIn, Instagram, WhatsApp), invites to contacts, event deck, and full walkthrough on 27 Oct.",
    outcome: null,
  },
  {
    date: "2026-10-13",
    title: "Founder content: video intro and outro scripts",
    hours: 0,
    description:
      "Drafted intro and outro scripts with 2-3 variations, benchmarked against Financially Incorrect and Lenny's Newsletter, and gave feedback on the Vol 9 YouTube framework.",
    outcome: "Reusable intro/outro framework for founder-style videos.",
  },
  {
    date: "2026-10-05",
    title: "Recruiters Ring Vol 9 & Q3 Retro",
    hours: 0,
    description:
      "Full Vol 9 retrospective plus a Q3 trend comparison across Vol 7-9: registration, attendance, cold outreach (Saleshandy), attendee feedback and email performance. Delivered a retro deck and supporting report.",
    outcome:
      "Traced the Vol 9 confirmation email sending to 0 people to a Zoho send-limit throttle (not unsubscribes), and set concrete Q4 bets.",
  },
  {
    date: "2026-10-01",
    title: "Recruiters Ring Vol 9 (24 Sep) - Event preparation and promotion",
    hours: 0,
    description:
      "Landing page, speakers and briefs, invites, social promotion, speaker spotlight posters, volunteer coordination session, event deck, and walkthrough on 22 Sep.",
    outcome: null,
  },
  {
    date: "2026-09-21",
    title: "Recruiters Ring: Email Performance & Conversion Analysis",
    hours: 0,
    description:
      "Analysed 9 newsletters and 10 outreach emails (May-Sep 2026) against registration and check-in data for Vol 6-9. Delivered two Excel workbooks with dashboards, covering newsletter performance, outreach performance, the Saleshandy cold list, and sender domain and timing.",
    outcome:
      "Found Guest Spotlights beat recaps, 4.1% of the Saleshandy cold list converted, missing UTMs broke attribution on two emails, and a sender-domain open-rate gap (hypothesis) needs follow-up.",
  },
  {
    date: "2026-09-17",
    title: "RR Vol. 8 - Speaker Outreach",
    hours: 0,
    description:
      "Shortlisted speakers, drafted and sent invitation campaigns to the cold list and the community warm list, prepared speaker and event briefs, and built a speaker pipeline.",
    outcome: "10 speaker leads: 4 from the community and 6 from cold outreach.",
  },
  {
    date: "2026-09-03",
    title: "Recruiters Ring Vol 7 - Content pipeline",
    hours: 0,
    description:
      "Turned Vol 7 conversations into a content calendar: four newsletter editions with blogs, quotable carousels, and speaker video clips for Instagram and LinkedIn.",
    outcome: "Structured content calendar with newsletters, carousels and clips published from one event.",
  },
  {
    date: "2026-09-03",
    title: "Recruiters Ring Vol 8 (27 Aug) - Event preparation and promotion",
    hours: 0,
    description:
      "Luma page, speakers and briefs, event poster, invites, social promotion, spotlight posters, volunteer coordination, event deck, registration insights, Menti polls, interview questions and placard design.",
    outcome: null,
  },
  {
    date: "2026-09-03",
    title: "Build Recruiters Ring Vol. 8 Edition Page",
    hours: 0,
    description:
      "Cloned the Playbook page, redesigned the clips section with YouTube videos, split the registration form into two parts recorded in Zoho, then published and tested the page.",
    outcome: "Vol 8 edition page live with registrations recorded in Zoho.",
  },
  {
    date: "2026-09-03",
    title: "Event Email Messaging",
    hours: 0,
    description:
      "Created and sent email journeys for Going, Pending Approval and Partial contacts, plus promotional blasts to the Luma audience.",
    outcome: "Targeted email journeys running for every registration audience.",
  },
  {
    date: "2026-08-06",
    title: "Recruiters Ring Vol. 7 - Post Event retro",
    hours: 0,
    description:
      "Prepared and presented the Vol 7 retro, comparing against Vol 6 on registrations, attendance, audience, lead sources, feedback and operations, and sent post-event blasts.",
    outcome: "Retro showed strong growth in registrations and attendance with high attendee satisfaction; set August targets.",
  },
  {
    date: "2026-08-05",
    title: "Recruiters Ring Vol 7 - Event preparation",
    hours: 0,
    description:
      "Created Menti poll questions, refined a speaker brief, prepared interview questions and sent another email blast to the recruiter list.",
    outcome: null,
  },
];

// ---------- run ----------
const run = db.transaction(() => {
  let org = db
    .prepare("SELECT id FROM organizations WHERE lower(name) = lower(?)")
    .get(ORG.name);
  if (!org) {
    const info = db
      .prepare("INSERT INTO organizations (name, role, color) VALUES (?, ?, ?)")
      .run(ORG.name, ORG.role, ORG.color);
    org = { id: Number(info.lastInsertRowid) };
    console.log(`Created organization: ${ORG.name}`);
  }

  let project = db
    .prepare("SELECT id FROM projects WHERE org_id = ? AND lower(name) = lower(?)")
    .get(org.id, PROJECT);
  if (!project) {
    const info = db
      .prepare("INSERT INTO projects (org_id, name) VALUES (?, ?)")
      .run(org.id, PROJECT);
    project = { id: Number(info.lastInsertRowid) };
    console.log(`Created project: ${PROJECT}`);
  }

  const exists = db.prepare(
    "SELECT id FROM tasks WHERE org_id = ? AND date = ? AND title = ?"
  );
  const insert = db.prepare(
    `INSERT INTO tasks (org_id, project_id, date, title, description, hours, status, outcome)
     VALUES (?, ?, ?, ?, ?, ?, 'done', ?)`
  );

  let added = 0;
  let skipped = 0;
  for (const t of tasks) {
    if (exists.get(org.id, t.date, t.title)) {
      skipped++;
      continue;
    }
    insert.run(org.id, project.id, t.date, t.title, t.description, t.hours, t.outcome);
    added++;
  }
  console.log(`Added ${added} tasks, skipped ${skipped} already present.`);
});

run();