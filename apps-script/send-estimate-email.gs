/*
 * Estimate Emailer - runs on Google's servers under Julia's own Google
 * account (via Apps Script), same pattern as calendar-availability.gs.
 *
 * REWRITTEN 2026-12-27. This URL is public, and the first version sent any
 * subject and message to any address, so a stranger could have sent mail
 * as Julia. Now the website only sends facts, and this script writes the
 * email itself. It sends just two emails:
 *
 *   kind "visitor" - Julia's standard estimate, to the visitor.
 *   kind "notice"  - a plain-text booking request, only ever to Julia.
 *
 * Anything else is refused. There are also limits on how many are sent.
 *
 * If event parts are renamed in quote.html (PHASE_DEFS), rename them in
 * PHASES below too, or they are left out of the visitor's email. If extra
 * fees are ever added to pricing.js, add a row for them here.
 */

var OWNER = "jewelsharpist@gmail.com";
var MAX_VISITOR_PER_DAY = 40;
var MAX_NOTICE_PER_DAY = 40;
var MAX_PER_ADDRESS = 5; // per 6 hours

var EVENTS = {
  wedding: { label: "Wedding", occasion: "wedding" },
  party: { label: "Party / Corporate Event", occasion: "event" },
  funeral: { label: "Funeral / Memorial", occasion: "funeral" }
};

var PHASES = [
  "Ceremony", "Cocktail Hour", "Dinner / Reception Music",
  "Service", "Visitation / Viewing", "Repast / Reception",
  "Arrival / Cocktail Reception", "Dinner / Main Activity",
  "Program / Speeches", "Post-Program Mingling"
];

var NOTES = [
  "Song requests are included at no extra charge (2 weeks notice required).",
  "Additional musicians (violin, guitar, cello) are available via referral and priced separately \u2014 not included in this estimate."
];
var CUSTOM_REASON = "This venue is more than 200 miles away, which typically requires an overnight stay and meal per diem. Julia will follow up directly to price this instead of an automatic quote.";

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.kind === "visitor") return sendVisitorEstimate(data);
    if (data.kind === "notice") return sendOwnerNotice(data);
    return jsonResponse({ error: "Unknown request" });
  } catch (err) {
    return jsonResponse({ error: "Could not send" });
  }
}

function sendVisitorEstimate(data) {
  var to = String(data.to || "").trim();
  // One plain address only: no commas or semicolons, so no hidden extra recipients
  if (to.length > 254 || !/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(to)) {
    return jsonResponse({ error: "A valid recipient email is required" });
  }
  var email = buildEstimate(data);
  if (!email) return jsonResponse({ error: "Invalid estimate details" });
  if (!underLimit("visitor", MAX_VISITOR_PER_DAY, to)) return jsonResponse({ error: "Limit reached" });

  GmailApp.sendEmail(to, "Your Harp Estimate from Jewels Harpist", email.text, {
    name: "Jewels Harpist", replyTo: OWNER, htmlBody: email.html
  });
  return jsonResponse({ sent: true });
}

function sendOwnerNotice(data) {
  if (!hasEvent(data.eventType)) return jsonResponse({ error: "Invalid event type" });
  var summary = String(data.summary || "").slice(0, 3000);
  if (!summary) return jsonResponse({ error: "summary is required" });
  if (!underLimit("notice", MAX_NOTICE_PER_DAY)) return jsonResponse({ error: "Limit reached" });

  var total = amount(data.total);
  var subject = "New Estimate Request - " + data.eventType + " - " +
    (total === null ? "Needs custom quote" : money(total));
  GmailApp.sendEmail(OWNER, subject, summary, { name: "Jewels Harpist", replyTo: OWNER });
  return jsonResponse({ sent: true });
}

/* Returns { text, html }, or null if any detail is not what the website sends. */
function buildEstimate(d) {
  if (!hasEvent(d.eventType)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return null;
  var start = clock(d.start), end = clock(d.end);
  if (!start || !end) return null;

  // Letters, hyphens and apostrophes only: a name can't carry a link or a phone number
  var name = String(d.name || "").replace(/[^\p{L}\p{M}'\u2019-]/gu, "").slice(0, 25) || "there";
  var event = EVENTS[d.eventType];
  var phases = (Array.isArray(d.phases) ? d.phases : []).filter(function (p, i, all) {
    return PHASES.indexOf(p) !== -1 && all.indexOf(p) === i;
  });
  var intro = "Please find your estimate for harp performance at your upcoming " + event.occasion + " outlined below.";
  var closing = "final pricing will be confirmed by Julia when she follows up, subject to our terms and conditions.";
  var follow = "Julia will follow up directly to work out pricing.";

  var text = ["Dear " + name + ",", "", intro, "", "Event type: " + event.label,
    "Date: " + d.date + ", " + start + " to " + end, ""];
  var middle = "";

  if (d.needsCustomQuote === true) {
    text.push("This event needs a custom quote: " + CUSTOM_REASON, follow);
    middle = '<div style="background:#fff8e6;border-left:3px solid #d4af37;padding:18px 22px;margin:24px 0;font-size:15px;line-height:1.6;color:#555;">' +
      CUSTOM_REASON + "<br><br>" + follow + "</div>";
  } else {
    var keys = ["playHours", "packagePrice", "downtimeHours", "downtimeFee", "travelMiles", "travelFee", "freeMiles", "total"];
    var n = {};
    for (var i = 0; i < keys.length; i++) {
      n[keys[i]] = amount(d[keys[i]]);
      if (n[keys[i]] === null) return null;
    }
    var rows = [["Performance Package (" + n.playHours + (n.playHours === 1 ? " hr" : " hrs") + " of playing)", n.packagePrice]];
    if (n.downtimeFee > 0) rows.push(["Downtime (" + n.downtimeHours + " hr gap)", n.downtimeFee]);
    rows.push([n.travelFee > 0 ? "Travel (" + n.travelMiles + " billable miles)" :
      "Travel (within the free " + n.freeMiles + " mile radius)", n.travelFee]);

    rows.forEach(function (r, i) {
      text.push(r[0] + ": " + money(r[1]));
      middle += '<tr><td style="padding:12px 0;border-bottom:1px solid #e8e8e8;font-size:15px;color:#555;">' + r[0] + "</td>" +
        '<td style="padding:12px 0;border-bottom:1px solid #e8e8e8;font-size:15px;text-align:right;white-space:nowrap;color:#2a2a2a;' +
        (i === 0 ? "font-weight:600;" : "") + '">' + money(r[1]) + "</td></tr>";
      if (i === 0 && phases.length) {
        text.push("Includes: " + phases.join(", "));
        middle += '<tr><td colspan="2" style="padding:0 0 12px;border-bottom:1px solid #e8e8e8;font-size:13px;color:#888;">Includes: ' + phases.join(", ") + "</td></tr>";
      }
    });
    text.push("", "Estimated Total: " + money(n.total));
    middle = '<table style="width:100%;border-collapse:collapse;margin:24px 0;">' + middle +
      '<tr><td style="padding:20px 0 0;font-size:18px;font-weight:700;color:#2a2a2a;border-top:2px solid #2a2a2a;">Estimated Total</td>' +
      '<td style="padding:20px 0 0;font-size:26px;font-weight:700;text-align:right;white-space:nowrap;color:#d4af37;border-top:2px solid #2a2a2a;">' + money(n.total) + "</td></tr></table>";
  }

  text.push("");
  text = text.concat(NOTES, ["", "This is a free, non-binding estimate - " + closing,
    "Questions? Call (706) 247-2919 or email " + OWNER + "."]);

  var html = '<div style="max-width:600px;margin:0 auto;background:#ffffff;font-family:Arial,Helvetica,sans-serif;">' +
    '<div style="background:#00331d;padding:36px 24px;text-align:center;">' +
    '<div style="color:#ffffff;font-size:22px;font-weight:700;letter-spacing:1px;">JEWELS HARPIST</div>' +
    '<div style="color:#d4af37;font-size:12px;letter-spacing:2px;text-transform:uppercase;margin-top:6px;">Your Instant Estimate</div></div>' +
    '<div style="padding:32px 28px;">' +
    '<p style="font-size:16px;line-height:1.6;color:#2a2a2a;margin:0 0 8px;">Dear ' + name + ",</p>" +
    '<p style="font-size:16px;line-height:1.6;color:#2a2a2a;margin:0 0 20px;">' + intro + "</p>" +
    '<div style="background:#f8f8f8;border-left:3px solid #d4af37;padding:18px 22px;margin-bottom:8px;">' +
    '<div style="font-size:11px;color:#888;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">' + event.label + "</div>" +
    '<div style="font-size:15px;color:#2a2a2a;">' + d.date + " &nbsp;&middot;&nbsp; " + start + " to " + end + "</div></div>" +
    middle +
    NOTES.map(function (t) {
      return '<p style="font-size:13px;color:#888;line-height:1.6;margin:0 0 8px;">' + t.replace("\u2014", "&mdash;") + "</p>";
    }).join("") +
    '<p style="font-size:13px;color:#999;line-height:1.6;margin-top:20px;">This is a free, non-binding estimate &mdash; ' + closing + "</p></div>" +
    '<div style="background:#00331d;padding:22px 24px;text-align:center;">' +
    '<div style="color:#ffffff;font-size:13px;">(706) 247-2919 &nbsp;|&nbsp; ' + OWNER + "</div>" +
    '<div style="color:rgba(255,255,255,0.6);font-size:11px;margin-top:6px;">Savannah, GA</div></div></div>';

  return { text: text.join("\n"), html: html };
}

/* Counts today's emails. Warns Julia once a day if a limit is hit. */
function underLimit(kind, max, address) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (address) {
      var cache = CacheService.getScriptCache();
      var key = "to:" + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, address.toLowerCase()));
      var sentTo = Number(cache.get(key) || 0);
      if (sentTo >= MAX_PER_ADDRESS) return false;
      cache.put(key, String(sentTo + 1), 21600);
    }
    var props = PropertiesService.getScriptProperties();
    var today = new Date().toISOString().slice(0, 10);
    var saved = (props.getProperty(kind) || "").split("|"); // "date|count"
    var count = saved[0] === today ? Number(saved[1]) : 0;
    if (count > max) return false;
    props.setProperty(kind, today + "|" + (count + 1));
    if (count < max) return true;
    GmailApp.sendEmail(OWNER, "Website estimate limit reached",
      "The estimate tool on jewelsharpist.com sent " + max + " emails today, so it has paused until tomorrow. " +
      "If you were not expecting a busy day, someone may be misusing it.");
    return false;
  } finally {
    lock.releaseLock();
  }
}

function hasEvent(type) {
  return typeof type === "string" && Object.prototype.hasOwnProperty.call(EVENTS, type);
}

function amount(v) {
  return typeof v === "number" && isFinite(v) && v >= 0 && v < 100000 ? Math.round(v * 100) / 100 : null;
}

function money(v) {
  return "$" + v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function clock(t) {
  var m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (!m) return null;
  var h = Number(m[1]);
  return (h % 12 || 12) + ":" + m[2] + (h < 12 ? " AM" : " PM");
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
