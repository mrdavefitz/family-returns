/**
 * CalendarReminders.gs: keeps each return's reminder on the Family Google Calendar in step with the app,
 * the moment a phone saves a change (the 6:40 PM daily check does the same, as a backup).
 *
 *   - A return still to go back, with a deadline, that isn't a surprise, has one all-day reminder two days
 *     before its deadline (or today, if that's already past), titled "Return: <item> (<store>)".
 *   - A pre-return, not decided yet: the same reminder, and its title ends in ", or keep it?".
 *   - Marked returned, refunded or kept: the reminder is deleted.
 *   - Undone (back to "to return"): the reminder comes back.
 *   - Turned into a surprise: the reminder is deleted, so the other person can't see it on the calendar.
 *   - Deadline, name, store or place changed: the reminder follows.
 *   - Deleted: the reminder is deleted.
 * The reminder's id and date are kept in the row's calendarEventId and calendarEventDate cells, and what it was last
 * matched to in calendarReminderFor. A row that says something else is put right after every save and every 5 minutes,
 * so a day when Google Calendar didn't answer, or a date changed by hand in the Sheet, sorts itself out.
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

/** Puts right every reminder that doesn't match its return. Costs one look at the list when they all do. Never throws. */
function catchUpCalendarReminders() {
  try {
    if (!familyCalendar()) return;
    removeLeftoverReminders();
    const startedAt = Date.now();
    const behind = readAllReturns().filter(isReminderBehind);
    // Reminders that have to go come first: one may be a surprise now.
    behind.sort((first, second) => wantsReminder(first) - wantsReminder(second)).forEach(record => {
      // A phone may be waiting for the answer. What's left is done next time.
      if (Date.now() - startedAt < 15000) syncCalendarReminder(record);
    });
  } catch (error) {
    console.error("Catching up on calendar reminders failed: " + error);
  }
}
function wantsReminder(record) {
  return record.status === "toReturn" && /^\d{4}-\d{2}-\d{2}$/.test(record.deadlineDate) && !record.isSurprise;
}
/** Everything the reminder shows, as one text. */
function reminderDetails(record) {
  return [record.deadlineDate, reminderTitle(record), record.dropOffPlace || ""].join(" | ");
}
function isReminderBehind(record) {
  return wantsReminder(record) ? !record.calendarEventId || record.calendarReminderFor !== reminderDetails(record) : Boolean(record.calendarEventId);
}

/**
 * Makes the calendar match one return. The return is read again under the lock, because it may have changed since the
 * caller looked. Answers the return as it now is. Never throws: a calendar problem must not stop a return being saved.
 */
function syncCalendarReminder(record) {
  try {
    const calendar = familyCalendar();
    if (!calendar || !record || !record.id) return record;
    return withSheetLock(() => {
      const latest = readReturn(record.id);
      return latest ? matchReminder(calendar, latest) : record;
    });
  } catch (error) {
    console.error("Calendar reminder for " + (record && record.id) + " failed: " + error);
    return record;
  }
}
function matchReminder(calendar, record) {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  const saveCells = cells => saveReturn(Object.assign({ id: record.id }, cells), Object.keys(cells));
  let event = record.calendarEventId ? findCalendarEvent(calendar, record.calendarEventId) : null;
  if (!wantsReminder(record)) {
    if (!record.calendarEventId) return record;
    // Returned, kept, refunded or now a surprise. A reminder already in the past is left as a record.
    if (event && (record.isSurprise || !record.calendarEventDate || record.calendarEventDate >= today)) event.deleteEvent();
    return saveCells({ calendarEventId: "", calendarEventDate: "", calendarReminderFor: "" });
  }

  const wantedDate = addDaysToDateText(record.deadlineDate, -REMINDER_DAYS_BEFORE_DEADLINE);
  let reminderDate = maxDateText(wantedDate, today);
  if (!event) {
    event = calendar.createAllDayEvent(reminderTitle(record), dateFromText(reminderDate), { location: record.dropOffPlace || "", description: reminderDescription(record) });
    // Written down at once: if a step below fails, the next try finds this one instead of making another.
    saveCells({ calendarEventId: event.getId().replace(/@google\.com$/, ""), calendarEventDate: reminderDate, calendarReminderFor: "" });
  } else {
    if (event.getTitle() !== reminderTitle(record)) event.setTitle(reminderTitle(record));
    if (event.getLocation() !== (record.dropOffPlace || "")) event.setLocation(record.dropOffPlace || "");
    if (event.getDescription() !== reminderDescription(record)) event.setDescription(reminderDescription(record));
    // One that has already gone off stays on its day, instead of moving to today again and again.
    if (record.calendarEventDate && record.calendarEventDate <= today && wantedDate <= record.calendarEventDate) reminderDate = record.calendarEventDate;
    if (record.calendarEventDate !== reminderDate) event.setAllDayDate(dateFromText(reminderDate));
  }
  // Not finished before: the 9 AM pop-up may be missing.
  if (!record.calendarReminderFor) {
    event.removeAllReminders();
    event.addPopupReminder(REMINDER_POPUP_MINUTES);
    event.setTransparency(CalendarApp.EventTransparency.TRANSPARENT);
  }
  // Only the reminder's own cells are written.
  return saveCells({ calendarEventDate: reminderDate, calendarReminderFor: reminderDetails(record) });
}

/** Takes a deleted return's reminder off the calendar. If the calendar doesn't answer, it is remembered and tried again. */
const LEFTOVER_REMINDERS = "LEFTOVER_REMINDERS";
function removeCalendarReminder(record) {
  if (!record || !record.calendarEventId) return;
  const properties = PropertiesService.getScriptProperties();
  properties.setProperty(LEFTOVER_REMINDERS, leftoverReminders().concat(record.calendarEventId).slice(-50).join(" "));
  removeLeftoverReminders();
}
function leftoverReminders() {
  return String(PropertiesService.getScriptProperties().getProperty(LEFTOVER_REMINDERS) || "").split(" ").filter(Boolean);
}
function removeLeftoverReminders() {
  if (!leftoverReminders().length) return;
  withSheetLock(() => {
    const stillThere = leftoverReminders().filter(eventId => {
      try {
        const calendar = familyCalendar();
        const event = calendar && findCalendarEvent(calendar, eventId);
        if (event) event.deleteEvent();
        return false;
      } catch (error) {
        console.error("Calendar reminder for a deleted return failed: " + error);
        return true;
      }
    });
    PropertiesService.getScriptProperties().setProperty(LEFTOVER_REMINDERS, stillThere.join(" "));
  });
}

/** Older versions left the reminder of a deleted return on the calendar. Only events this app wrote itself are looked at. Never throws. */
function removeRemindersWithoutAReturn() {
  try {
    const calendar = familyCalendar();
    if (!calendar) return;
    withSheetLock(() => {
      const inUse = readAllReturns().map(record => String(record.calendarEventId || "").replace(/@google\.com$/, "")).filter(Boolean);
      const today = new Date();
      calendar.getEvents(today, new Date(today.getTime() + 400 * 86400000), { search: "Return:" })
        .filter(event => /^Return: /.test(event.getTitle()) && event.getDescription().indexOf(APP_ADDRESS) >= 0 && inUse.indexOf(event.getId().replace(/@google\.com$/, "")) < 0)
        .forEach(event => event.deleteEvent());
    });
  } catch (error) {
    console.error("Taking away old calendar reminders failed: " + error);
  }
}

/**
 * Calendar ids from the Calendar API (as the daily check stores them) need "@google.com" for CalendarApp. Answers null
 * when the event is gone. Throws when the calendar doesn't answer: that isn't the same, and would make a second reminder.
 */
function findCalendarEvent(calendar, eventId) {
  return calendar.getEventById(/@/.test(eventId) ? eventId : eventId + "@google.com");
}

function reminderTitle(record) {
  return "Return: " + (record.itemName || "an item") + (record.storeName ? " (" + record.storeName + ")" : "") + (record.isPreReturn ? ", or keep it?" : "");
}

function reminderDescription(record) {
  return (record.isPreReturn ? "A pre-return: decide by " : "Return by ") + Utilities.formatDate(dateFromText(record.deadlineDate), Session.getScriptTimeZone(), "EEE MMM d") + ". Open the Returns app for the code: " + APP_ADDRESS;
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
