import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const DEFAULT_WIDTH = 360;
const MIN_WIDTH = 280;
const MAX_WIDTH = 640;

const DEFAULT_EVENTS_HEIGHT = 160;
const MIN_EVENTS_HEIGHT = 90;
const MAX_EVENTS_HEIGHT = 520;

const MARGIN_RIGHT = 20;
const MARGIN_TOP = 16;

const STATE_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'desktop-calendar-widget.json']);

const EVENT_COLORS = [
    '#7986cb', // Lavender
    '#33b679', // Sage
    '#ab47bc', // Grape
    '#e67c73', // Flamingo
    '#f6bf26', // Banana
    '#f4511e', // Tangerine
    '#039be5', // Peacock
    '#42a5f5', // Blueberry
    '#26a69a', // Teal
    '#ec407a', // Rose
];

function colorForEvent(ev, index) {
    const key = `${ev.id || ''}|${ev.summary || ''}`;
    let hash = 0;
    for (let i = 0; i < key.length; i++)
        hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
    const idx = (Math.abs(hash) + index) % EVENT_COLORS.length;
    return EVENT_COLORS[idx];
}

const MONTHS_PT = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const WEEKDAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
           a.getMonth() === b.getMonth() &&
           a.getDate() === b.getDate();
}

function formatTime(date) {
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
}

function formatDateBr(date) {
    const d = String(date.getDate()).padStart(2, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    return `${d}/${m}/${date.getFullYear()}`;
}

function extractLinks(text) {
    if (!text)
        return [];
    const seen = new Set();
    const links = [];
    const regex = /(https?:\/\/[^\s<>()"']+|www\.[^\s<>()"']+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
        let raw = match[0].replace(/[.,;:!?)]+$/, '');
        let uri = raw;
        if (raw.startsWith('www.'))
            uri = `https://${raw}`;
        else if (!raw.startsWith('http://') && !raw.startsWith('https://') && raw.includes('@'))
            uri = `mailto:${raw}`;
        if (!seen.has(uri)) {
            seen.add(uri);
            links.push({label: raw, uri});
        }
    }
    return links;
}

export default class DesktopCalendarTerminalExtension extends Extension {
    enable() {
        this._selectedDate = new Date();
        this._displayMonth = new Date(
            this._selectedDate.getFullYear(),
            this._selectedDate.getMonth(),
            1
        );

        this._widgetWidth = DEFAULT_WIDTH;
        this._eventsHeight = DEFAULT_EVENTS_HEIGHT;
        this._loadState();

        this._repositionTimeoutId = 0;
        this._refreshTimerId = 0;
        this._dragCaptureId = 0;
        this._dragging = false;
        this._popup = null;
        this._popupEventKey = null;
        this._popupKeyCaptureId = 0;

        this._eventSource = new Calendar.DBusEventSource();
        this._eventChangedId = this._eventSource.connect('changed', () => {
            this._renderCalendar();
            this._renderEvents();
        });

        this._buildUI();
        Main.layoutManager._backgroundGroup.add_child(this._container);

        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            this._layoutWidgets();
        });

        this._requestMonthRange();
        this._renderCalendar();
        this._renderEvents();
        this._applySize();

        // Periodic refresh every 5 minutes (updates "today" and events)
        this._refreshTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 300, () => {
            this._requestMonthRange();
            this._renderCalendar();
            this._renderEvents();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        this._stopResizeDrag();
        this._closeEventPopup();

        if (this._refreshTimerId) {
            GLib.Source.remove(this._refreshTimerId);
            this._refreshTimerId = 0;
        }
        if (this._repositionTimeoutId) {
            GLib.Source.remove(this._repositionTimeoutId);
            this._repositionTimeoutId = 0;
        }
        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }
        if (this._eventSource) {
            if (this._eventChangedId) {
                this._eventSource.disconnect(this._eventChangedId);
                this._eventChangedId = 0;
            }
            this._eventSource.destroy();
            this._eventSource = null;
        }
        if (this._container) {
            this._container.destroy();
            this._container = null;
        }
    }

    _loadState() {
        try {
            const file = Gio.File.new_for_path(STATE_FILE);
            if (!file.query_exists(null))
                return;
            const [ok, contents] = file.load_contents(null);
            if (!ok)
                return;
            const data = JSON.parse(new TextDecoder().decode(contents));
            if (typeof data.width === 'number')
                this._widgetWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(data.width)));
            if (typeof data.eventsHeight === 'number')
                this._eventsHeight = Math.max(MIN_EVENTS_HEIGHT, Math.min(MAX_EVENTS_HEIGHT, Math.round(data.eventsHeight)));
        } catch (_e) {
            // ignore corrupt/missing state
        }
    }

    _saveState() {
        try {
            const file = Gio.File.new_for_path(STATE_FILE);
            const payload = JSON.stringify({
                width: this._widgetWidth,
                eventsHeight: this._eventsHeight,
            });
            file.replace_contents(payload, null, false, Gio.FileCreateFlags.NONE, null);
        } catch (_e) {
            // ignore
        }
    }

    _buildUI() {
        this._container = new St.BoxLayout({
            vertical: true,
            style_class: 'dct-calendar-card',
            reactive: true,
        });

        // Header: Month Year + < Hoje >
        const header = new St.BoxLayout({
            vertical: false,
            style_class: 'dct-header',
            x_expand: true,
        });

        this._monthLabel = new St.Label({
            text: '',
            style_class: 'dct-month-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._monthLabel);

        const prevBtn = new St.Button({
            label: '◀',
            style_class: 'dct-nav-btn',
            reactive: true,
            can_focus: true,
        });
        prevBtn.connect('clicked', () => {
            this._closeEventPopup();
            this._displayMonth = new Date(
                this._displayMonth.getFullYear(),
                this._displayMonth.getMonth() - 1,
                1
            );
            this._requestMonthRange();
            this._renderCalendar();
        });

        const todayBtn = new St.Button({
            label: 'Hoje',
            style_class: 'dct-nav-btn',
            reactive: true,
            can_focus: true,
        });
        todayBtn.connect('clicked', () => {
            this._closeEventPopup();
            this._selectedDate = new Date();
            this._displayMonth = new Date(
                this._selectedDate.getFullYear(),
                this._selectedDate.getMonth(),
                1
            );
            this._requestMonthRange();
            this._renderCalendar();
            this._renderEvents();
        });

        const nextBtn = new St.Button({
            label: '▶',
            style_class: 'dct-nav-btn',
            reactive: true,
            can_focus: true,
        });
        nextBtn.connect('clicked', () => {
            this._closeEventPopup();
            this._displayMonth = new Date(
                this._displayMonth.getFullYear(),
                this._displayMonth.getMonth() + 1,
                1
            );
            this._requestMonthRange();
            this._renderCalendar();
        });

        header.add_child(prevBtn);
        header.add_child(todayBtn);
        header.add_child(nextBtn);
        this._container.add_child(header);

        // Weekday labels
        this._weekdaysRow = new St.BoxLayout({
            vertical: false,
            style_class: 'dct-weekdays',
        });
        this._weekdayLabels = [];
        for (const wd of WEEKDAYS_PT) {
            const lbl = new St.Label({
                text: wd,
                style_class: 'dct-weekday-label',
            });
            this._weekdayLabels.push(lbl);
            this._weekdaysRow.add_child(lbl);
        }
        this._container.add_child(this._weekdaysRow);

        // Days grid container
        this._daysBox = new St.BoxLayout({vertical: true});
        this._container.add_child(this._daysBox);

        // Divider
        this._container.add_child(new St.Widget({style_class: 'dct-divider'}));

        // Events header
        this._eventsHeader = new St.Label({
            text: 'COMPROMISSOS DE HOJE',
            style_class: 'dct-events-header',
        });
        this._container.add_child(this._eventsHeader);

        // Scrollable events list
        this._eventsScroll = new St.ScrollView({
            style_class: 'dct-events-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        this._eventsList = new St.BoxLayout({vertical: true});
        this._eventsScroll.add_child(this._eventsList);
        this._container.add_child(this._eventsScroll);

        // Bottom resize bar (handle on bottom-left since widget is anchored on the right)
        const resizeBar = new St.BoxLayout({
            vertical: false,
            style_class: 'dct-resize-bar',
            x_expand: true,
        });

        const resizeHandle = new St.Button({
            label: '↙',
            style_class: 'dct-resize-handle',
            reactive: true,
            can_focus: false,
        });
        resizeHandle.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._startResizeDrag(x, y);
            return Clutter.EVENT_STOP;
        });

        resizeBar.add_child(resizeHandle);
        this._container.add_child(resizeBar);
    }

    _startResizeDrag(startX, startY) {
        this._stopResizeDrag();
        this._dragging = true;
        this._dragStartX = startX;
        this._dragStartY = startY;
        this._dragStartWidth = this._widgetWidth;
        this._dragStartEventsHeight = this._eventsHeight;

        this._dragCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._dragging)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type === Clutter.EventType.MOTION) {
                const [curX, curY] = event.get_coords();
                // Dragging left increases width (widget is anchored to the right edge)
                const dx = this._dragStartX - curX;
                const dy = curY - this._dragStartY;

                this._widgetWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(this._dragStartWidth + dx)));
                this._eventsHeight = Math.max(MIN_EVENTS_HEIGHT, Math.min(MAX_EVENTS_HEIGHT, Math.round(this._dragStartEventsHeight + dy)));
                this._applySize();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_RELEASE) {
                this._stopResizeDrag();
                this._saveState();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _stopResizeDrag() {
        this._dragging = false;
        if (this._dragCaptureId) {
            global.stage.disconnect(this._dragCaptureId);
            this._dragCaptureId = 0;
        }
    }

    _cellWidth() {
        return Math.max(32, Math.floor((this._widgetWidth - 36) / 7));
    }

    _applySize() {
        if (!this._container)
            return;

        this._container.set_width(this._widgetWidth);
        if (this._eventsScroll) {
            this._eventsScroll.set_height(this._eventsHeight);
            this._eventsScroll.set_style(`height: ${this._eventsHeight}px; min-height: ${this._eventsHeight}px; max-height: ${this._eventsHeight}px;`);
        }

        const cw = this._cellWidth();
        for (const lbl of this._weekdayLabels)
            lbl.set_width(cw);

        if (this._daysBox) {
            for (const row of this._daysBox.get_children()) {
                for (const btn of row.get_children())
                    btn.set_width(cw);
            }
        }

        this._layoutWidgets();
    }

    _requestMonthRange() {
        if (!this._eventSource)
            return;
        const year = this._displayMonth.getFullYear();
        const month = this._displayMonth.getMonth();
        const start = new Date(year, month, 1);
        start.setDate(start.getDate() - 7);
        const end = new Date(year, month + 1, 7);
        try {
            this._eventSource.requestRange(start, end);
        } catch (e) {
            console.error(`DesktopCalendar: requestRange failed: ${e}`);
        }
    }

    _renderCalendar() {
        const year = this._displayMonth.getFullYear();
        const month = this._displayMonth.getMonth();
        const today = new Date();
        const cw = this._cellWidth();

        this._monthLabel.text = `${MONTHS_PT[month]} ${year}`;
        this._daysBox.destroy_all_children();

        const firstDay = new Date(year, month, 1);
        const startWeekday = firstDay.getDay();
        const startDate = new Date(year, month, 1 - startWeekday);

        for (let week = 0; week < 6; week++) {
            const row = new St.BoxLayout({
                vertical: false,
                style_class: 'dct-days-row',
            });

            for (let d = 0; d < 7; d++) {
                const cellDate = new Date(
                    startDate.getFullYear(),
                    startDate.getMonth(),
                    startDate.getDate() + week * 7 + d
                );

                const classes = ['dct-day-btn'];
                if (cellDate.getMonth() !== month)
                    classes.push('dct-day-other');
                if (sameDay(cellDate, today))
                    classes.push('dct-day-today');
                else if (sameDay(cellDate, this._selectedDate))
                    classes.push('dct-day-selected');

                if (this._eventSource) {
                    const b = new Date(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate(), 0, 0, 0);
                    const e = new Date(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate(), 23, 59, 59);
                    try {
                        if (this._eventSource.getEvents(b, e).length > 0)
                            classes.push('dct-day-has-event');
                    } catch (_err) {
                        // ignore
                    }
                }

                const btn = new St.Button({
                    label: String(cellDate.getDate()),
                    style_class: classes.join(' '),
                    reactive: true,
                });
                btn.set_width(cw);
                btn.connect('clicked', () => {
                    this._closeEventPopup();
                    this._selectedDate = cellDate;
                    this._renderCalendar();
                    this._renderEvents();
                });
                row.add_child(btn);
            }
            this._daysBox.add_child(row);
        }

        this._scheduleLayout();
    }

    _renderEvents() {
        this._eventsList.destroy_all_children();
        const today = new Date();
        const sel = this._selectedDate;

        if (sameDay(sel, today)) {
            this._eventsHeader.text = 'COMPROMISSOS DE HOJE';
        } else {
            const dd = String(sel.getDate()).padStart(2, '0');
            const mm = String(sel.getMonth() + 1).padStart(2, '0');
            this._eventsHeader.text = `COMPROMISSOS (${dd}/${mm})`;
        }

        const begin = new Date(sel.getFullYear(), sel.getMonth(), sel.getDate(), 0, 0, 0);
        const end = new Date(sel.getFullYear(), sel.getMonth(), sel.getDate(), 23, 59, 59);

        let events = [];
        if (this._eventSource) {
            try {
                events = this._eventSource.getEvents(begin, end) || [];
            } catch (e) {
                console.error(`DesktopCalendar: getEvents failed: ${e}`);
            }
        }

        if (events.length === 0) {
            this._eventsList.add_child(new St.Label({
                text: 'Nenhum compromisso para este dia.',
                style_class: 'dct-no-events',
            }));
        } else {
            events.forEach((ev, idx) => {
                const accent = colorForEvent(ev, idx);
                const rowBox = new St.BoxLayout({
                    vertical: true,
                    x_expand: true,
                });

                const timeText = ev.allDay
                    ? 'Dia todo'
                    : `${formatTime(ev.date)}${ev.end ? ' – ' + formatTime(ev.end) : ''}`;

                const timeLbl = new St.Label({
                    text: timeText,
                    style_class: 'dct-event-time',
                });
                timeLbl.set_style(`color: ${accent};`);
                rowBox.add_child(timeLbl);

                const sumLbl = new St.Label({
                    text: ev.summary || '(Sem título)',
                    style_class: 'dct-event-summary',
                });
                rowBox.add_child(sumLbl);

                const rowBtn = new St.Button({
                    style_class: 'dct-event-row',
                    reactive: true,
                    can_focus: true,
                    x_expand: true,
                    child: rowBox,
                });
                rowBtn.set_style(`border-left: 3px solid ${accent};`);
                rowBtn.connect('clicked', () => {
                    this._toggleEventPopup(ev, accent);
                });
                this._eventsList.add_child(rowBtn);
            });
        }

        this._scheduleLayout();
    }

    _scheduleLayout() {
        if (this._repositionTimeoutId)
            GLib.Source.remove(this._repositionTimeoutId);
        this._repositionTimeoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._repositionTimeoutId = 0;
            this._layoutWidgets();
            return GLib.SOURCE_REMOVE;
        });
    }

    _layoutWidgets() {
        if (!this._container)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const topBarHeight = Main.panel ? Main.panel.height : 32;
        const x = monitor.x + monitor.width - this._widgetWidth - MARGIN_RIGHT;
        const y = monitor.y + topBarHeight + MARGIN_TOP;

        this._container.set_position(x, y);

        if (this._popup) {
            const [, natW] = this._popup.get_preferred_width(-1);
            const popupWidth = Math.max(356, natW || 356);
            const popupX = Math.max(monitor.x + 12, x - popupWidth - 12);
            this._popup.set_position(popupX, y);
        }
    }

    _closeEventPopup() {
        if (this._popupKeyCaptureId) {
            global.stage.disconnect(this._popupKeyCaptureId);
            this._popupKeyCaptureId = 0;
        }
        if (this._popup) {
            this._popup.destroy();
            this._popup = null;
        }
        this._popupEventKey = null;
    }

    _fetchEventDetails(ev, callback) {
        try {
            const helperPath = GLib.build_filenamev([this.path, 'eds-helper.py']);
            const proc = Gio.Subprocess.new(
                ['python3', helperPath, String(ev.id || ''), String(ev.summary || '')],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, null, (_p, res) => {
                try {
                    const [, stdout] = proc.communicate_utf8_finish(res);
                    const data = stdout ? JSON.parse(stdout) : {};
                    callback(data);
                } catch (_e) {
                    callback({});
                }
            });
        } catch (_e) {
            callback({});
        }
    }

    _toggleEventPopup(ev, accent = '#7986cb') {
        const key = `${ev.id || ''}|${ev.summary || ''}|${ev.date ? ev.date.getTime() : ''}`;
        if (this._popup && this._popupEventKey === key) {
            this._closeEventPopup();
            return;
        }
        this._closeEventPopup();
        this._popupEventKey = key;

        const card = new St.BoxLayout({
            vertical: true,
            style_class: 'dct-popup-card',
            reactive: true,
        });
        card.set_style(`border-top: 3px solid ${accent};`);

        // Header: Title + Close
        const header = new St.BoxLayout({
            vertical: false,
            x_expand: true,
        });
        const titleLbl = new St.Label({
            text: ev.summary || '(Sem título)',
            style_class: 'dct-popup-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleLbl.clutter_text.line_wrap = true;
        header.add_child(titleLbl);

        const closeBtn = new St.Button({
            label: '✕',
            style_class: 'dct-popup-close',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.START,
        });
        closeBtn.connect('clicked', () => this._closeEventPopup());
        header.add_child(closeBtn);
        card.add_child(header);

        // Date & time
        const dateStr = ev.date ? formatDateBr(ev.date) : '';
        const timeStr = ev.allDay
            ? 'Dia todo'
            : `${ev.date ? formatTime(ev.date) : ''}${ev.end ? ' – ' + formatTime(ev.end) : ''}`;
        const metaLbl = new St.Label({
            text: `${dateStr}  •  ${timeStr}`,
            style_class: 'dct-popup-meta',
        });
        metaLbl.set_style(`color: ${accent};`);
        card.add_child(metaLbl);

        // Scrollable details + clickable links
        const scroll = new St.ScrollView({
            style_class: 'dct-popup-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        const body = new St.BoxLayout({vertical: true, x_expand: true});
        body.add_child(new St.Label({
            text: 'Carregando detalhes...',
            style_class: 'dct-no-events',
        }));

        scroll.add_child(body);
        card.add_child(scroll);

        // Footer button to open GNOME Calendar
        const openCalBtn = new St.Button({
            label: 'Abrir no Calendário',
            style_class: 'dct-popup-footer-btn',
            reactive: true,
            can_focus: true,
            x_expand: true,
        });
        openCalBtn.connect('clicked', () => {
            try {
                Gio.Subprocess.new(['gnome-calendar'], Gio.SubprocessFlags.NONE);
            } catch (e) {
                console.error(`DesktopCalendar: failed to open gnome-calendar: ${e}`);
            }
            this._closeEventPopup();
        });
        card.add_child(openCalBtn);

        this._popup = card;
        Main.layoutManager._backgroundGroup.add_child(this._popup);
        this._layoutWidgets();

        this._popupKeyCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                this._closeEventPopup();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Fetch full description, location & links from Evolution Data Server cache
        this._fetchEventDetails(ev, details => {
            if (this._popup !== card || this._popupEventKey !== key)
                return;

            body.destroy_all_children();

            const location = details.location || ev.location || '';
            const description = details.description || ev.description || '';
            const combinedText = `${location}\n${description}`.trim();

            if (location) {
                const locLbl = new St.Label({
                    text: `📍 ${location}`,
                    style_class: 'dct-popup-desc',
                });
                locLbl.clutter_text.line_wrap = true;
                body.add_child(locLbl);
            }

            if (description) {
                const descLbl = new St.Label({
                    text: description.trim(),
                    style_class: 'dct-popup-desc',
                });
                descLbl.clutter_text.line_wrap = true;
                body.add_child(descLbl);
            } else if (!location) {
                body.add_child(new St.Label({
                    text: 'Sem detalhes adicionais.',
                    style_class: 'dct-no-events',
                }));
            }

            const links = extractLinks(combinedText);
            for (const link of links) {
                const shortLabel = link.label.length > 42
                    ? `${link.label.slice(0, 39)}...`
                    : link.label;
                const linkBtn = new St.Button({
                    label: `🔗 ${shortLabel}`,
                    style_class: 'dct-popup-link',
                    reactive: true,
                    can_focus: true,
                    x_expand: true,
                });
                linkBtn.connect('clicked', () => {
                    try {
                        Gio.AppInfo.launch_default_for_uri(link.uri, null);
                    } catch (e) {
                        console.error(`DesktopCalendar: failed to open link ${link.uri}: ${e}`);
                    }
                });
                body.add_child(linkBtn);
            }
        });
    }
}
