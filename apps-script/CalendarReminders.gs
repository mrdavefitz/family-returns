/**
 * CalendarReminders.gs: keeps each return's reminder on the Family Google Calendar in step with the app,
 * the moment a phone saves a change (the 6:40 PM daily check does the same, as a backup).
 *
 *   - A return still to go back, with a deadline, that isn't a surprise, has one all-day reminder two days
 *     before its deadline (or today, if that's already past), titled "Return: <item> (<store>)".
 *   - Marked returned, refunded or kept: the reminder is deleted.
 *   - Undone (back to "to return"): the reminder comes back.
 *   - Turned into a surprise: the reminder is deleted, so the other person can't see it on the calendar.
 *   - Deadline changed: the reminder moves.
 * The reminder's id and date are kept in the row's calendarEventId and calendarEventDate cells.
 *
 * One-time setup: put the Family calendar's id in FAMILY_CALENDAR_ID_IN_CODE (Google Calendar > Settings >
 * the calendar > Integrate calendar > Calendar ID), run allowCalendarReminders once and allow calendar access,
 * then redeploy the web app as a new version.
 */

/** Left empty in the shared copy on GitHub; set in the live script. Empty means reminders are left to the daily check. */
const FAMILY_CALENDAR_ID_IN_CODE = "";
/** Days before the deadline that the reminder sits on. */
const REMINDER_DAYS_BEFORE_DEADLINE = 2;
/** The phone pop-up goes off at 9 AM on the reminder day (15 hours before the end of the day before). */
const REMINDER_POPUP_MINUTES = 900;

/** Run once from the editor so Google asks for calendar access. */
function allowCalendarReminders() {
  const calendar = familyCalendar();
  Logger.log(calendar ? "Calendar reminders are on for " + calendar.getName() + ". Now redeploy the web app as a new version." : "Put the Family calendar id into FAMILY_CALENDAR_ID_IN_CODE first.");
}

function familyCalendar() {
  return FAMILY_CALENDAR_ID_IN_CODE ? CalendarApp.getCalendarById(FAMILY_CALENDAR_ID_IN_CODE) : null;
}

/**
 * Makes the calendar match one return, then saves the reminder's id and date back onto the row.
 * Answers the return as it now is. Never throws: a calendar problem must not stop a return being saved.
 */
function syncCalendarReminder(record) {
  try {
    const calendar = familyCalendar();
    if (!calendar || !record || !record.id) return record;

    const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    const wantsReminder = record.status === "toReturn" && Boolean(record.deadlineDate) && !record.isSurprise;
    const existingEvent = record.calendarEventId ? findCalendarEvent(calendar, record.calendarEventId) : null;
    let changes = null;

    if (wantsReminder) {
      const reminderDate = maxDateText(addDaysToDateText(record.deadlineDate, -REMINDER_DAYS_BEFORE_DEADLINE), today);
      if (existingEvent) {
        if (record.calendarEventDate !== reminderDate) {
          existingEvent.setAllDayDate(dateFromText(reminderDate));
          changes = { calendarEventDate: reminderDate };
        }
      } else {
        const newEvent = calendar.createAllDayEvent(reminderTitle(record), dateFromText(reminderDate), {
          location: record.dropOffPlace || "",
          description: "Return by " + Utilities.formatDate(dateFromText(record.deadlineDate), Session.getScriptTimeZone(), "EEE MMM d") + ". Open the Returns app for the code: " + APP_ADDRESS
        });
        newEvent.removeAllReminders();
        newEvent.addPopupReminder(REMINDER_POPUP_MINUTES);
        newEvent.setTransparency(CalendarApp.EventTransparency.TRANSPARENT);
        changes = { calendarEventId: newEvent.getId().replace(/@google\.com$/, ""), calendarEventDate: reminderDate };
      }
    } else if (record.calendarEventId) {
      // Returned, kept, refunded or now a surprise. A reminder already in the past is left as a record.
      if (existingEvent && (record.isSurprise || !record.calendarEventDate || record.calendarEventDate >= today)) existingEvent.deleteEvent();
      changes = { calendarEventId: "", calendarEventDate: "" };
    }

    if (!changes) return record;
    // Read the row again just before writing, so a change made on the other phone a moment ago isn't undone.
    const latest = readAllReturns().find(row => row.id === record.id) || record;
    return saveReturn(Object.assign({}, latest, changes));
  } catch (error) {
    console.error("Calendar reminder for " + (record && record.id) + " failed: " + error);
    return record;
  }
}

/** Calendar ids from the Calendar API (as the daily check stores them) need "@google.com" for CalendarApp. */
function findCalendarEvent(calendar, eventId) {
  try {
    return calendar.getEventById(/@/.test(eventId) ? eventId : eventId + "@google.com");
  } catch (error) {
    return null;
  }
}

function reminderTitle(record) {
  return "Return: " + (record.itemName || "an item") + (record.storeName ? " (" + record.storeName + ")" : "");
}

function dateFromText(dateText) {
  const [year, month, day] = String(dateText).split("-").map(Number);
  return new Date(year, month - 1, day);
}

function addDaysToDateText(dateText, days) {
  const date = dateFromText(dateText);
  date.setDate(date.getDate() + days);
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function maxDateText(first, second) {
  return first > second ? first : second;
}
