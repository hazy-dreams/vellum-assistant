/** Declarative help for the `assistant email` command. */

import type { CliCommandHelp } from "../lib/cli-command-help.js";

export const emailHelp: CliCommandHelp = {
  name: "email",
  description:
    "Your own email inbox: read what arrived, reply to your guardian, and send email",
  options: [
    { flags: "--json", description: "Machine-readable compact JSON output" },
  ],
  helpText: `
Read and send email from this assistant's own AgentMail inbox. An inbox is
connected on the Email page under Channels.

Examples:
  $ assistant email status
  $ assistant email list --direction inbound
  $ assistant email download %3Cabc%40mail.example.com%3E
  $ assistant email reply %3Cabc%40mail.example.com%3E -b "On it"
  $ assistant email send user@example.com -s "Hello" -b "Hi there"
  $ assistant email attachment %3Cabc%40mail.example.com%3E --list`,
  subcommands: [
    {
      name: "status",
      description: "Show this assistant's email address",
      helpText: `
Examples:
  $ assistant email status
  Address: mybot@example.com

  $ assistant email status --json
  {"address":"mybot@example.com"}`,
    },
    {
      name: "list",
      description: "List received and sent emails for this assistant",
      options: [
        {
          flags: "-d, --direction <direction>",
          description: "Filter by direction: inbound, outbound, or all",
          defaultValue: "all",
        },
        {
          flags: "-l, --limit <count>",
          description: "Maximum number of results",
          defaultValue: "20",
        },
        {
          flags: "--since <date>",
          description: "Only show messages since this date (ISO 8601)",
        },
      ],
      helpText: `
Lists email messages for this assistant, newest first. Shows the direction,
timestamp, message id, from, to and subject of each message.

Examples:
  $ assistant email list
  $ assistant email list --direction inbound --limit 5
  $ assistant email list --since 2026-04-01 --json`,
    },
    {
      name: "download",
      args: "<message-id>",
      description: "Download a specific email message",
      options: [
        {
          flags: "--format <type>",
          description: "Output format: text, html, json (default: text)",
          defaultValue: "text",
        },
        {
          flags: "-o, --output <path>",
          description: "Write to file instead of stdout",
        },
      ],
      helpText: `
Arguments:
  message-id   Email message id (from \`assistant email list\`)

The default format shows headers and the plain-text body. Use --format html
for the HTML body, or --format json for the full message object.

Examples:
  $ assistant email download %3Cabc%40mail.example.com%3E
  $ assistant email download %3Cabc%40mail.example.com%3E --format json
  $ assistant email download %3Cabc%40mail.example.com%3E -o email.txt`,
    },
    {
      name: "reply",
      args: "<message-id>",
      description: "Reply to an email your guardian sent you",
      options: [
        { flags: "-b, --body <text>", description: "Email body (plain text)" },
        { flags: "-f, --file <path>", description: "Read body from file" },
        { flags: "--html <path>", description: "HTML body file (optional)" },
        {
          flags: "--attach <path>",
          description: "File to attach (repeatable)",
        },
      ],
      helpText: `
Arguments:
  message-id   Id of the guardian's email (from \`assistant email list\`)

Replies in the same thread, to the guardian's verified address only. It needs no
approval and refuses an email from anyone else. To answer someone else, use
\`assistant email send\` with --reply-to, which asks the guardian first.

Body source priority: --body flag > --file flag > stdin (if not a TTY).

Examples:
  $ assistant email reply %3Cabc%40mail.example.com%3E -b "Done, see attached" --attach report.pdf
  ✓ Replied (message id: %3Cdef%40mail.example.com%3E)`,
    },
    {
      name: "send",
      args: "<to...>",
      description: "Send an email from this assistant",
      options: [
        { flags: "-s, --subject <text>", description: "Subject line" },
        { flags: "-b, --body <text>", description: "Email body (plain text)" },
        { flags: "-f, --file <path>", description: "Read body from file" },
        { flags: "--html <path>", description: "HTML body file (optional)" },
        { flags: "--cc <address>", description: "CC recipient (repeatable)" },
        { flags: "--bcc <address>", description: "BCC recipient (repeatable)" },
        {
          flags: "--attach <path>",
          description: "File to attach (repeatable)",
        },
        {
          flags: "--reply-to <email_id>",
          description:
            "Reply in the thread of this email, which also sets the subject",
        },
      ],
      helpText: `
Arguments:
  to   Recipient email address(es) — one or more

Sends an email from the assistant's connected inbox.

Body source priority: --body flag > --file flag > stdin (if not a TTY).

With --reply-to the email goes into that message's thread and keeps the
thread's subject, so -s is ignored. It still goes to the <to> you give.

Examples:
  $ assistant email send user@example.com -s "Hello" -b "Hi there"
  ✓ Sent to user@example.com (message id: %3Cabc%40mail.example.com%3E)

  $ assistant email send a@example.com b@example.com --cc c@example.com -s "Team" -b "Hi all"

  $ assistant email send user@example.com -b "Thanks!" --reply-to %3Cabc%40mail.example.com%3E

  $ assistant email send user@example.com -s "Report" -b "Attached" --attach report.pdf --attach data.csv

  $ assistant email send user@example.com -s "Hello" -b "Hi" --json
  {"message_id":"%3Cabc%40mail.example.com%3E","thread_id":"..."}`,
    },
    {
      name: "attachment",
      args: "<message-id> [attachment-id]",
      description: "Download email attachments",
      options: [
        {
          flags: "--all",
          description: "Download all attachments for the message",
        },
        {
          flags: "-o, --output <dir>",
          description: "Output directory (default: current directory)",
          defaultValue: ".",
        },
        {
          flags: "--list",
          description: "List attachments without downloading",
        },
      ],
      helpText: `
Arguments:
message-id      Email message id (from \`assistant email list\`)
attachment-id   Attachment id (required unless --all or --list)

Download one or all attachments from a specific email message. Use
--list to see available attachments without downloading.

Examples:
$ assistant email attachment %3Cabc%40mail.example.com%3E --list
$ assistant email attachment %3Cabc%40mail.example.com%3E att_xyz1
$ assistant email attachment %3Cabc%40mail.example.com%3E att_xyz1 -o ./downloads/
$ assistant email attachment %3Cabc%40mail.example.com%3E --all
$ assistant email attachment %3Cabc%40mail.example.com%3E --all -o ./attachments/
$ assistant email attachment %3Cabc%40mail.example.com%3E --list --json`,
    },
  ],
};
