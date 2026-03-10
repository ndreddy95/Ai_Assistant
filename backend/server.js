import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { HfInference } from "@huggingface/inference";
import { createServer } from "http";
import { Server } from "socket.io";
import cron from "node-cron";
import pool, { initDB } from "./db.js";
import nodemailer from "nodemailer";
import { google } from "googleapis";
import * as chrono from "chrono-node";


dotenv.config();

const app = express();
const httpServer = createServer(app);

const io = new Server(httpServer, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"],
    },
});

const port = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// Hugging Face API
const hf = new HfInference(process.env.HF_API_KEY);

// Nodemailer setup
const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
    },
});

// Google OAuth2 setup
const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
);

let googleTokens = null;

// ===============================
// SYSTEM PROMPT
// ===============================

const SYSTEM_PROMPT = `
You are an AI assistant that analyzes user messages and determines the user's intent for an AI productivity assistant application.

Your job is NOT to answer the user.
Your job is to classify the intent and extract structured information.

The assistant supports the following capabilities:

1. Answering general questions
2. Creating reminders (lightweight tasks)
3. Scheduling calendar events (meetings, appointments, duration-based events)

INTENT TYPES

question
create_reminder
create_calendar_event
general_chat

EXTRACT FIELDS

intent
task (the title/description of the event or reminder)
time (extract exactly what the user said about time/date)
duration (for calendar events, e.g., "1 hour", "30 minutes". Default to "30 minutes" if not mentioned)
person (if mentioned)

Note: Dates are often provided in DD-MM-YYYY format (e.g., 10-3-2026 means March 10, 2026).

Return ONLY JSON.

Example Reminder:
{
 "intent": "create_reminder",
 "task": "buy milk",
 "time": "at 6pm today",
 "duration": "0",
 "person": ""
}

Example Calendar Event:
{
 "intent": "create_calendar_event",
 "task": "Sync meeting with Team",
 "time": "tomorrow at 10 am",
 "duration": "1 hour",
 "person": "Team"
}
`;

// ===============================
// CLASSIFY MESSAGE API
// ===============================

app.post("/api/classify", async (req, res) => {
    const { message } = req.body;

    if (!message) {
        return res.status(400).json({
            error: "Message is required",
        });
    }

    try {
        const hfPrompt = `${SYSTEM_PROMPT}

User message: "${message}"

Output ONLY JSON.`;

        const response = await hf.chatCompletion({
            model: "meta-llama/Meta-Llama-3-8B-Instruct",
            messages: [{ role: "user", content: hfPrompt }],
            max_tokens: 200,
            temperature: 0.1,
            wait_for_model: true,
        });

        const resultText = response.choices[0].message.content;

        let jsonResult;

        try {
            const clean = resultText
                .replace(/```json/g, "")
                .replace(/```/g, "")
                .trim();

            jsonResult = JSON.parse(clean);
        } catch (err) {
            console.error("Invalid JSON from AI:", resultText);

            return res.status(500).json({
                error: "AI returned invalid JSON",
            });
        }

        let assistantReply = "";

        // ===============================
        // CREATE REMINDER
        // ===============================

        if (
            jsonResult.intent === "create_reminder" &&
            jsonResult.task &&
            jsonResult.time
        ) {
            try {
                const timePrompt = `Task: Convert the user's time description into a MySQL DATETIME format (YYYY-MM-DD HH:mm:ss).
Current local time: ${new Date().toLocaleString('sv-SE').replace('T', ' ')} (Monday)
User said time: "${jsonResult.time}"

Rule: If the user provides a date like "10-3-2026", it is in DD-MM-YYYY format.
Rule: "10 am" should be converted to "10:00:00".

Calculate the absolute date and time.
Output format: YYYY-MM-DD HH:mm:ss
Constraint: RETURN ONLY THE DATE STRING. NO EXPLANATIONS. NO MARKDOWN. NO CODE. NO OTHER TEXT.`;

                const timeResponse = await hf.chatCompletion({
                    model: "meta-llama/Meta-Llama-3-8B-Instruct",
                    messages: [{ role: "user", content: timePrompt }],
                    max_tokens: 50,
                    temperature: 0.1,
                    wait_for_model: true,
                });

                let dbTime = timeResponse.choices[0].message.content.trim();

                // Extra safety: Extract the YYYY-MM-DD HH:mm:ss pattern if the AI was verbose
                const dateRegex = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;
                const match = dbTime.match(dateRegex);
                if (match) {
                    dbTime = match[0];
                } else {
                    // Fallback to removing common unwanted characters if regex fails
                    dbTime = dbTime.replace(/['"`\n\r]/g, "").trim();
                }

                console.log("Parsed reminder time:", dbTime);

                // Instead of inserting here, we return the parsed details to the frontend
                // so it can prompt for an email address.
                jsonResult.dbTime = dbTime;
                assistantReply = `I'll help you set a reminder to "${jsonResult.task}" for ${jsonResult.time}. Please enter your email address in the popup to confirm! ⏰`;
            } catch (dbErr) {
                console.error("Parsing Error:", dbErr.message);
                assistantReply = `I understood you want a reminder, but I had trouble parsing the time.`;
            }
        }

        // ===============================
        // CREATE CALENDAR EVENT
        // ===============================

        else if (jsonResult.intent === "create_calendar_event" && jsonResult.task && jsonResult.time) {
            if (!googleTokens) {
                return res.json({
                    intentConfig: jsonResult,
                    needsAuth: true,
                    reply: `I need you to connect your Google Calendar first! I've opened a prompt for you to authenticate.`
                });
            } else {
                try {
                    const now = new Date();
                    const durationText = jsonResult.duration || '30 minutes';

                    // Parse duration into milliseconds
                    let durationMs = 30 * 60 * 1000;
                    const durationMatch = durationText.match(/(\d+)\s*(hour|hr|minute|min)/i);
                    if (durationMatch) {
                        const val = parseInt(durationMatch[1]);
                        const unit = durationMatch[2].toLowerCase();
                        durationMs = unit.startsWith('hour') || unit.startsWith('hr')
                            ? val * 60 * 60 * 1000
                            : val * 60 * 1000;
                    }

                    console.log('[Calendar] jsonResult:', JSON.stringify(jsonResult));
                    console.log('[Calendar] durationMs:', durationMs);

                    // Parse with explicit IST timezone (UTC+5:30 = 330 min offset)
                    // We use `chrono.en.GB.parse` because it expects dates in DD-MM-YYYY format which is more common here.
                    const parsed = chrono.en.GB.parse(jsonResult.time, { instant: now, timezone: 330 }, { forwardDate: true });

                    console.log('[Calendar] Chrono results:', JSON.stringify(parsed.map(p => ({
                        text: p.text,
                        start: p.start?.date()?.toISOString(),
                        end: p.end?.date()?.toISOString() ?? null
                    }))));

                    let startDate, endDate;

                    if (parsed.length === 0) {
                        return res.json({
                            intentConfig: jsonResult,
                            reply: `I couldn't parse the date/time from your message. Please try again with a clearer time like "Tomorrow at 10 AM for 1 hour".`
                        });
                    }

                    // First result always has the start time
                    startDate = parsed[0].start.date();

                    if (parsed[0].end) {
                        // e.g. "7 AM to 9 AM" — chrono finds a single result with start+end range
                        endDate = parsed[0].end.date();
                    } else if (parsed.length >= 2) {
                        // e.g. two separate times were found
                        endDate = parsed[1].start.date();
                    } else {
                        // Only one time, use duration
                        endDate = new Date(startDate.getTime() + durationMs);
                    }

                    // Safety check: durationMs must be at least 30 mins (1800000 ms)
                    if (!durationMs || durationMs <= 0) {
                        durationMs = 30 * 60 * 1000;
                    }

                    // Safety check: end must be after start
                    if (!endDate || endDate <= startDate) {
                        console.warn('[Calendar] endDate <= startDate or invalid — applying duration fallback');
                        endDate = new Date(startDate.getTime() + durationMs);
                    }

                    // Format as explicit IST offset string: "YYYY-MM-DDTHH:mm:ss+05:30"
                    // Safer than toISOString() (UTC/Z) because Google Calendar gets exact local time
                    const IST_OFFSET_MS = 330 * 60 * 1000;
                    const toISTString = (date) =>
                        new Date(date.getTime() + IST_OFFSET_MS)
                            .toISOString().replace(/\.\d{3}Z$/, '+05:30');

                    const startISO = toISTString(startDate);
                    const endISO = toISTString(endDate);

                    const isAllDay = !parsed[0].start.isCertain('hour');

                    console.log('[Calendar] Final → Start:', startISO, '| End:', endISO, '| isAllDay:', isAllDay);

                    oauth2Client.setCredentials(googleTokens);
                    const calendar = google.calendar({ version: "v3", auth: oauth2Client });

                    const event = {
                        summary: jsonResult.task,
                        description: `Created by AI Assistant. Person: ${jsonResult.person || 'N/A'}`,
                        location: jsonResult.location || '',
                    };

                    if (isAllDay) {
                        // Google Calendar all-day events use YYYY-MM-DD
                        const startISTStr = startISO.split('T')[0];

                        // Default 1-day event; the end date is exclusive in Google Calendar all-day events
                        const endAllDay = new Date(startDate.getTime() + 24 * 60 * 60 * 1000);
                        const endISTStr = toISTString(endAllDay).split('T')[0];

                        event.start = { date: startISTStr };
                        event.end = { date: endISTStr };

                        assistantReply = `Calendar event created: "${jsonResult.task}" on ${startDate.toLocaleString('en-IN', { dateStyle: 'medium' })} (All-day).`;
                    } else {
                        event.start = { dateTime: startISO };
                        event.end = { dateTime: endISO };

                        assistantReply = `Calendar event created: "${jsonResult.task}" on ${startDate.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} – ${endDate.toLocaleString('en-IN', { timeStyle: 'short' })}.`;
                    }

                    console.log('[Calendar] Sending to Google:', JSON.stringify(event));

                    await calendar.events.insert({
                        calendarId: "primary",
                        resource: event,
                    });
                } catch (calErr) {
                    console.error("Calendar Error:", calErr);
                    assistantReply = `Error creating calendar event: ${calErr.message}`;
                }
            }
        }

        // ===============================
        // NORMAL CHAT
        // ===============================

        else {
            // Fetch tasks to provide context to the AI
            let taskContext = "No pending tasks.";
            try {
                const [tasks] = await pool.query("SELECT title FROM tasks WHERE completed = false");
                if (tasks.length > 0) {
                    taskContext = tasks.map(t => `- ${t.title}`).join("\n");
                }
            } catch (err) {
                console.error("Task Context Fetch Error:", err);
            }

            const chatPrompt = `You are a helpful AI personal assistant. 
You have access to the user's Task Manager list. If the user asks about their tasks, chores, or what they need to do, use this list to answer:
Current Pending Tasks:
${taskContext}

User: ${message}

Assistant:`;

            const chatResponse = await hf.chatCompletion({
                model: "meta-llama/Meta-Llama-3-8B-Instruct",
                messages: [{ role: "user", content: chatPrompt }],
                max_tokens: 300,
                temperature: 0.7,
                wait_for_model: true,
            });

            assistantReply = chatResponse.choices[0].message.content.trim();
        }

        res.json({
            intentConfig: jsonResult,
            reply: assistantReply,
        });
    } catch (error) {
        console.error("Error classifying message:", error);

        res.status(500).json({
            error: "Failed to classify message",
        });
    }
});

// ===============================
// GOOGLE AUTH ROUTES
// ===============================

app.get("/api/auth/google", (req, res) => {
    const url = oauth2Client.generateAuthUrl({
        access_type: "offline",
        scope: ["https://www.googleapis.com/auth/calendar"],
    });
    res.redirect(url);
});

app.get("/api/auth/google/callback", async (req, res) => {
    const { code } = req.query;
    try {
        const { tokens } = await oauth2Client.getToken(code);
        googleTokens = tokens;
        res.redirect("http://localhost:3000/?auth_success=true");
    } catch (error) {
        console.error("Error getting tokens:", error);
        res.status(500).send("Auth Failed");
    }
});

app.get("/api/auth/status", (req, res) => {
    res.json({ connected: !!googleTokens });
});

// Endpoint to save a reminder after email is provided
app.post("/api/reminders", async (req, res) => {
    const { task, scheduled_time, email } = req.body;
    try {
        await pool.query(
            "INSERT INTO reminders (task, scheduled_time, email) VALUES (?, ?, ?)",
            [task, scheduled_time, email]
        );
        res.json({ success: true, message: "Reminder set successfully!" });
    } catch (error) {
        console.error("Error saving reminder:", error);
        res.status(500).json({ error: "Failed to save reminder" });
    }
});

// ===============================
// TASK MANAGER ROUTES
// ===============================

// Get all tasks
app.get("/api/tasks", async (req, res) => {
    try {
        const [rows] = await pool.query("SELECT * FROM tasks ORDER BY created_at DESC");
        res.json(rows);
    } catch (error) {
        console.error("Error fetching tasks:", error);
        res.status(500).json({ error: "Failed to fetch tasks" });
    }
});

// Create a new task
app.post("/api/tasks", async (req, res) => {
    const { title, description } = req.body;
    if (!title) return res.status(400).json({ error: "Title is required" });

    try {
        const [result] = await pool.query(
            "INSERT INTO tasks (title, description) VALUES (?, ?)",
            [title, description || ""]
        );
        res.json({ success: true, id: result.insertId });
    } catch (error) {
        console.error("Error creating task:", error);
        res.status(500).json({ error: "Failed to create task" });
    }
});

// Update a task (edit or toggle completion)
app.put("/api/tasks/:id", async (req, res) => {
    const { id } = req.params;
    const { title, description, completed } = req.body;

    try {
        // Build dynamic query based on provided fields
        const updates = [];
        const values = [];
        if (title !== undefined) { updates.push("title = ?"); values.push(title); }
        if (description !== undefined) { updates.push("description = ?"); values.push(description); }
        if (completed !== undefined) { updates.push("completed = ?"); values.push(completed ? 1 : 0); }

        if (updates.length === 0) return res.status(400).json({ error: "No fields to update" });

        values.push(id);
        const query = `UPDATE tasks SET ${updates.join(", ")} WHERE id = ?`;

        await pool.query(query, values);
        res.json({ success: true });
    } catch (error) {
        console.error("Error updating task:", error);
        res.status(500).json({ error: "Failed to update task" });
    }
});

// Delete a task
app.delete("/api/tasks/:id", async (req, res) => {
    const { id } = req.params;
    try {
        await pool.query("DELETE FROM tasks WHERE id = ?", [id]);
        res.json({ success: true });
    } catch (error) {
        console.error("Error deleting task:", error);
        res.status(500).json({ error: "Failed to delete task" });
    }
});

// ===============================
// DAILY BRIEFING ROUTE
// ===============================

app.get("/api/briefing", async (req, res) => {
    try {
        // 1. Fetch pending tasks from database
        const [tasks] = await pool.query(
            "SELECT title FROM tasks WHERE completed = false ORDER BY created_at DESC LIMIT 3"
        );
        const taskList = tasks.map(t => t.title).join(", ");

        // 2. Fetch upcoming Google Calendar events (next 48 hours)
        let calendarEvents = [];
        if (googleTokens) {
            try {
                oauth2Client.setCredentials(googleTokens);
                const calendar = google.calendar({ version: "v3", auth: oauth2Client });

                const now = new Date();
                const endWindow = new Date(now.getTime() + 48 * 60 * 60 * 1000); // 48 hours from now

                const eventsRes = await calendar.events.list({
                    calendarId: "primary",
                    timeMin: now.toISOString(),
                    timeMax: endWindow.toISOString(),
                    maxResults: 3,
                    singleEvents: true,
                    orderBy: "startTime",
                });

                const events = eventsRes.data.items || [];
                calendarEvents = events.map(e => {
                    const start = e.start.dateTime || e.start.date;
                    return `"${e.summary}" at ${new Date(start).toLocaleString('en-IN', { timeStyle: 'short', dateStyle: 'short' })}`;
                });
            } catch (calErr) {
                console.error("Error fetching calendar for briefing:", calErr.message);
            }
        }

        const eventsText = calendarEvents.length > 0 ? calendarEvents.join(" AND ") : "No upcoming calendar events.";
        const tasksText = tasks.length > 0 ? taskList : "No pending tasks.";

        // Determine time of day
        const hour = new Date().getHours();
        let greeting = "Good evening";
        if (hour < 12) greeting = "Good morning";
        else if (hour < 17) greeting = "Good afternoon";

        // 3. Generate Briefing with AI
        const prompt = `You are a friendly AI personal assistant. Write a short, encouraging daily briefing for the user. 
Start by saying exactly: "${greeting}!" and then seamlessly weave in this information:
Tasks to focus on: ${tasksText}
Upcoming Calendar Events: ${eventsText}

Keep the tone enthusiastic but professional, and keep it under 4 sentences. Do not use generic phrases like "Here is your briefing".`;

        const chatResponse = await hf.chatCompletion({
            model: "meta-llama/Meta-Llama-3-8B-Instruct",
            messages: [{ role: "user", content: prompt }],
            max_tokens: 150,
            temperature: 0.6,
            wait_for_model: true,
        });

        res.json({
            success: true,
            briefing: chatResponse.choices[0].message.content.trim()
        });

    } catch (error) {
        console.error("Error generating briefing:", error);
        res.status(500).json({ error: "Failed to generate briefing" });
    }
});

// ===============================
// SOCKET CONNECTION
// ===============================

io.on("connection", (socket) => {
    console.log("Frontend connected:", socket.id);
});

// ===============================
// CRON REMINDER CHECK
// ===============================

cron.schedule("*/10 * * * * *", async () => {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM reminders WHERE status="pending" AND scheduled_time <= NOW()'
        );

        for (const reminder of rows) {
            console.log("Reminder Triggered:", reminder.task);

            io.emit("reminder_alert", {
                taskId: reminder.id,
                message: `⏰ Reminder: Time to ${reminder.task}!`,
            });

            // Send Email if available
            if (reminder.email) {
                const mailOptions = {
                    from: process.env.EMAIL_USER,
                    to: reminder.email,
                    subject: `AI Assistant Reminder: ${reminder.task}`,
                    text: `Hello! This is an automated reminder from your AI assistant.\n\nTask: ${reminder.task}\nScheduled Time: ${reminder.scheduled_time}`,
                };

                transporter.sendMail(mailOptions, (error, info) => {
                    if (error) {
                        console.error("Error sending email:", error);
                    } else {
                        console.log("Email sent:", info.response);
                    }
                });
            }

            await pool.query(
                "UPDATE reminders SET status='completed' WHERE id=?",
                [reminder.id]
            );
        }
    } catch (err) { }
});



httpServer.listen(port, "0.0.0.0", async () => {
    await initDB();
    console.log(`Backend server running on port ${port}`);
});