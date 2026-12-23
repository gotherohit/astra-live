export interface ToolParameterSchema {
  type: 'string' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  items?:
    | { type: 'string'; enum?: string[] }
    | { type: 'object'; properties: Record<string, ToolParameterSchema>; required: string[] };
}

export interface DesktopToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameterSchema>;
  required: string[];
}

const HOLD_KEYS: ToolParameterSchema = {
  type: 'array',
  items: { type: 'string', enum: ['ctrl', 'shift', 'alt'] },
  description:
    'click, drag, scroll: keys to hold meanwhile, e.g. ["shift"] to select several or keep proportions, ["ctrl"] while scrolling to zoom.'
};

export const DESKTOP_TOOLS: DesktopToolDefinition[] = [
  {
    name: 'run_steps',
    description:
      'Do up to 8 actions (30 when drawing) in a row without waiting for you in between. This is the normal way to work: plan every step you can already foresee and send them together. Astra Live waits for each screen, finds controls by their visible text (also ones that only appear after an earlier step), and stops and shows you the screen as soon as something is not as expected.',
    parameters: {
      steps: {
        type: 'array',
        description:
          'Example: [{"tool":"open_app","app_name":"notepad"},{"tool":"click","label":"Add New Tab","window":"Notepad"},{"tool":"type_text","text":"hello","window":"Untitled"}]',
        items: {
          type: 'object',
          properties: {
            tool: {
              type: 'string',
              description: 'What to do in this step.',
              enum: [
                'open_app', 'open_url', 'focus_window', 'click', 'hover', 'type_text',
                'press_hotkey', 'set_value', 'scroll', 'drag', 'draw_strokes', 'wait', 'switch_monitor', 'draw_on_overlay'
              ]
            },
            window: {
              type: 'string',
              description:
                'Part of the title that the front window must have before this step. Give it before typing or pressing keys.'
            },
            label: { type: 'string', description: 'click: the visible text of the target, exactly as shown.' },
            element_id: { type: 'number', description: 'click: ID from the UI controls list, if you have it.' },
            x: { type: 'number', description: 'click, scroll: 0..1000, only for targets without text.' },
            y: { type: 'number', description: 'click, scroll: 0..1000.' },
            double_click: { type: 'boolean', description: 'click: double-click.' },
            triple_click: { type: 'boolean', description: 'click: selects a whole line or paragraph.' },
            hold_ms: { type: 'number', description: 'press_hotkey: hold the keys down this long.' },
            text: { type: 'string', description: 'type_text: the exact text. draw_on_overlay: what to say about it.' },
            submit: { type: 'boolean', description: 'type_text: press Enter afterwards.' },
            keys: { type: 'array', items: { type: 'string' }, description: 'press_hotkey: e.g. ["ctrl","t"].' },
            app_name: { type: 'string', description: 'open_app.' },
            url: { type: 'string', description: 'open_url.' },
            query: { type: 'string', description: 'focus_window: part of the window title.' },
            delta_y: { type: 'number', description: 'scroll: positive scrolls down.' },
            from_x: { type: 'number', description: 'drag.' },
            from_y: { type: 'number', description: 'drag.' },
            to_x: { type: 'number', description: 'drag.' },
            to_y: { type: 'number', description: 'drag.' },
            ms: { type: 'number', description: 'wait: milliseconds.' },
            hold_keys: HOLD_KEYS,
            repeat: { type: 'number', description: 'press_hotkey: how many times.' },
            value: { type: 'number', description: 'set_value: the number to set.' },
            action: { type: 'string', enum: ['diagram', 'circle', 'box', 'arrow', 'note', 'clear'], description: 'draw_on_overlay: what to draw.' },
            target: { type: 'string', description: 'draw_on_overlay: visible text of the control to point at.' },
            title: { type: 'string', description: 'draw_on_overlay.' },
            nodes: { type: 'array', items: { type: 'string' }, description: 'draw_on_overlay: boxes of a diagram.' },
            edges: { type: 'array', items: { type: 'string' }, description: 'draw_on_overlay: arrows, "From -> To: label".' },
            left: { type: 'number', description: 'draw_strokes: canvas area.' },
            top: { type: 'number', description: 'draw_strokes.' },
            right: { type: 'number', description: 'draw_strokes.' },
            bottom: { type: 'number', description: 'draw_strokes.' },
            strokes: { type: 'array', items: { type: 'string' }, description: 'draw_strokes: see that tool.' },
            keep: { type: 'boolean', description: 'draw_on_overlay: true adds to what is already drawn.' },
            width: { type: 'number', description: 'draw_on_overlay: box, circle.' },
            height: { type: 'number', description: 'draw_on_overlay: box, circle.' },
            needs_review: { type: 'boolean', description: 'true for anything sensitive or hard to undo.' },
            reason: { type: 'string', description: 'Why, shown on the approval card.' }
          },
          required: ['tool']
        }
      },
      done_message: {
        type: 'string',
        description:
          'Only if these steps finish everything the user asked: a confirmation of a few words. If every step works, Astra Live shows it and ends the task without asking you again. Leave it out when you need to read or check the result.'
      }
    },
    required: ['steps']
  },
  {
    name: 'open_url',
    description:
      'Open a website URL directly in the user’s browser (much faster and more reliable than clicking browser icons or typing into address bars).',
    parameters: {
      url: {
        type: 'string',
        description: 'Full URL to open (e.g. "https://www.makemytrip.com" or "https://www.google.com/search?q=goa+packages").'
      }
    },
    required: ['url']
  },
  {
    name: 'open_app',
    description:
      'Open or bring to front ANY app installed on this PC, by the name the user says (e.g. "chrome", "excel", "premiere pro", "obs", "settings"). It knows the whole Start menu. Always prefer this over clicking taskbar icons. Do not replace a desktop app with its website unless the user agrees.',
    parameters: {
      app_name: {
        type: 'string',
        description: 'Friendly name of the application to open or focus.'
      }
    },
    required: ['app_name']
  },
  {
    name: 'focus_window',
    description:
      'Bring an already-open desktop window to the foreground by matching part of its window title (e.g. "Chrome", "MakeMyTrip", "Notepad", "Visual Studio Code").',
    parameters: {
      query: {
        type: 'string',
        description: 'Substring of the window title to focus.'
      }
    },
    required: ['query']
  },
  {
    name: 'list_windows',
    description:
      'List all currently visible desktop window titles and report which window currently has keyboard focus.',
    parameters: {},
    required: []
  },
  {
    name: 'list_controls',
    description:
      'Read the live Windows UI Automation accessibility tree of the active window and return exact [role, label, center_x, center_y] coordinates (0..1000) of clickable buttons, tabs, links, and inputs.',
    parameters: {},
    required: []
  },
  {
    name: 'switch_monitor',
    description:
      'Switch which monitor Astra Live views and clicks on (e.g. when the user says "check the other screen" or an app is on Monitor 2). Omit monitor to toggle to the other screen, or pass 1, 2, etc.',
    parameters: {
      monitor: {
        type: 'number',
        description: 'Optional 1-based monitor number (1 = primary, 2 = second monitor). Omit to cycle to the other screen.'
      }
    },
    required: []
  },
  {
    name: 'click',
    description:
      'Click a UI element. Prefer element_id from the UI controls list [id, role, label, x, y]: the click then follows the real control even if it moved. If the target is not in the list, give normalized x and y (0..1000). If it is small or unclear, call look_closer first.',
    parameters: {
      element_id: {
        type: 'number',
        description: 'Preferred: ID from the UI controls list [id, role, label, x, y]. IDs keep their meaning during the whole task.'
      },
      x: { type: 'number', description: 'Normalized X coordinate (0..1000). Used if element_id is omitted.' },
      y: { type: 'number', description: 'Normalized Y coordinate (0..1000). Used if element_id is omitted.' },
      label: {
        type: 'string',
        description: 'The visible text of the target, exactly as shown. For an icon without text, what it does.'
      },
      in_closeup: {
        type: 'boolean',
        description: 'Set true if x and y are positions inside the last look_closer picture instead of the whole screen.'
      },
      button: {
        type: 'string',
        description: 'Mouse button to click. Defaults to "left".',
        enum: ['left', 'right', 'middle']
      },
      double_click: {
        type: 'boolean',
        description: 'Set true to double-click instead of single-click.'
      },
      triple_click: { type: 'boolean', description: 'Set true to select a whole line or paragraph of text.' },
      hold_keys: HOLD_KEYS,
      needs_review: {
        type: 'boolean',
        description:
          'Set true before clicking anything sensitive (send, pay, checkout, delete, publish, permissions, security).'
      },
      reason: {
        type: 'string',
        description: 'Brief reason for this click (shown on approval card if needs_review is true).'
      }
    },
    required: ['label']
  },
  {
    name: 'hover',
    description: 'Rest the mouse pointer on something without clicking: shows tooltips, names of icons and menus that open on hover.',
    parameters: {
      element_id: { type: 'number', description: 'ID from the UI controls list.' },
      x: { type: 'number', description: 'Normalized X (0..1000), if it is not in the list.' },
      y: { type: 'number', description: 'Normalized Y (0..1000), if it is not in the list.' },
      label: { type: 'string', description: 'What it is.' }
    },
    required: ['label']
  },
  {
    name: 'look_closer',
    description:
      'Get a full-resolution picture of a small part of the screen. Use it before clicking something small, dense or hard to read that is not in the UI controls list. Then click inside that picture with in_closeup=true.',
    parameters: {
      x: { type: 'number', description: 'Center X of the area (0..1000).' },
      y: { type: 'number', description: 'Center Y of the area (0..1000).' },
      size: { type: 'number', description: 'Width and height of the area on the 0..1000 grid (100..500). Default 250.' }
    },
    required: ['x', 'y']
  },
  {
    name: 'type_text',
    description: 'Type Unicode text into the currently focused desktop input field.',
    parameters: {
      text: { type: 'string', description: 'Exact text to type.' },
      label: { type: 'string', description: 'Short label describing the field being typed into.' },
      submit: { type: 'boolean', description: 'If true, press Enter after typing.' },
      needs_review: {
        type: 'boolean',
        description: 'Set true if typing sensitive content, commands, or submitting a message/form.'
      },
      reason: { type: 'string', description: 'Brief reason for typing this text.' }
    },
    required: ['text']
  },
  {
    name: 'press_hotkey',
    description: 'Press a keyboard shortcut or key (e.g. ["ctrl", "c"], ["alt", "tab"], ["enter"]).',
    parameters: {
      keys: {
        type: 'array',
        items: { type: 'string' },
        description: 'Ordered list of keys in the shortcut chord.'
      },
      repeat: { type: 'number', description: 'How many times to press it (1 to 50), e.g. arrow keys.' },
      hold_ms: { type: 'number', description: 'Hold the keys down this long (up to 5000), e.g. to walk in a game.' },
      label: { type: 'string', description: 'Human-readable description of what this shortcut does.' },
      needs_review: {
        type: 'boolean',
        description: 'Set true if the hotkey closes apps, submits, sends, or deletes something Ctrl+Z cannot bring back (files, emails, records). Not for ordinary edits in a document.'
      },
      reason: { type: 'string', description: 'Brief reason for this shortcut.' }
    },
    required: ['keys']
  },
  {
    name: 'scroll',
    description: 'Scroll vertically or horizontally at a normalized (0..1000) screen position.',
    parameters: {
      x: { type: 'number', description: 'Normalized X (0..1000). Omit x and y to scroll the active window.' },
      y: { type: 'number', description: 'Normalized Y (0..1000).' },
      delta_y: {
        type: 'number',
        description: 'Vertical wheel ticks, not pixels: positive is down, one tick is about 2 lines, 3 to 8 is usual. To read a long list, go on in steps smaller than the visible part until the end.'
      },
      delta_x: {
        type: 'number',
        description: 'Optional horizontal scroll ticks (positive scrolls right).'
      },
      label: { type: 'string', description: 'Short description of the scroll area.' },
      hold_keys: HOLD_KEYS
    },
    required: ['delta_y']
  },
  {
    name: 'drag',
    description: 'Click and drag from one normalized (0..1000) point to another.',
    parameters: {
      from_x: { type: 'number', description: 'Start normalized X (0..1000).' },
      from_y: { type: 'number', description: 'Start normalized Y (0..1000).' },
      to_x: { type: 'number', description: 'End normalized X (0..1000).' },
      to_y: { type: 'number', description: 'End normalized Y (0..1000).' },
      label: { type: 'string', description: 'Short description of the drag action.' },
      hold_keys: HOLD_KEYS
    },
    required: ['from_x', 'from_y', 'to_x', 'to_y']
  },
  {
    name: 'set_value',
    description:
      'Set a slider, dial or number control from the controls list to an exact number. The list shows its current value. Better than dragging or arrow keys.',
    parameters: {
      element_id: { type: 'number', description: 'Its number in the controls list.' },
      label: { type: 'string', description: 'Its label.' },
      value: { type: 'number', description: 'The value it should have.' },
      needs_review: { type: 'boolean', description: 'true if the change is hard to undo.' }
    },
    required: ['label', 'value']
  },
  {
    name: 'create_image',
    description:
      'Make a realistic or finished-looking picture with an image model, for any app or document. Astra Live itself asks the user first and shows the cost, so do not ask them separately. Use it only when a drawing by hand or the tools of the app cannot give what the user wants. If they say no, respect it.',
    parameters: {
      prompt: { type: 'string', description: 'What the picture shows: subject, style, light, background.' },
      paste: { type: 'boolean', description: 'Also paste it into the window in front (Ctrl+V). Select the right place first.' },
      wide: { type: 'boolean', description: 'true for 16:9, otherwise square.' }
    },
    required: ['prompt']
  },
  {
    name: 'draw_strokes',
    description:
      'Draw a picture with the mouse in a drawing app such as Paint. Best inside run_steps, so that one call holds many colours: click a colour, draw_strokes, set the brush size, click the next colour, draw_strokes, and so on, always with the same canvas area. Give the part of the empty canvas to draw in (left, top, right, bottom on the screen grid, a little inside its edges); the strokes use their own square space of 0..1000 inside it, which is never stretched. For a sketch use lines. For a painting use areas of colour first and lines only for details.',
    parameters: {
      left: { type: 'number', description: 'Canvas area, screen grid 0..1000.' },
      top: { type: 'number', description: 'Canvas area, screen grid 0..1000.' },
      right: { type: 'number', description: 'Canvas area, screen grid 0..1000.' },
      bottom: { type: 'number', description: 'Canvas area, screen grid 0..1000.' },
      strokes: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Up to 200. "x,y x,y x,y" is a smooth curve through the points, "line x,y x,y" keeps corners, "ellipse cx,cy rx,ry" is an outline, "area/14 x,y x,y x,y x,y" paints the whole inside of a smooth closed shape with the current brush, in rows 14 apart (make that a little less than the brush is wide). Example: ["area/20 500,120 700,330 640,640 500,760 360,640 300,330","430,270 455,255 480,270"]'
      }
    },
    required: ['left', 'top', 'right', 'bottom', 'strokes']
  },
  {
    name: 'wait',
    description: 'Wait briefly for a page load or UI transition before acting again.',
    parameters: {
      ms: { type: 'number', description: 'Milliseconds: up to 5000, or up to 60000 with until_change.' },
      until_change: {
        type: 'boolean',
        description: 'Return as soon as the screen changes: an opponent moved, an export or upload finished.'
      },
      reason: { type: 'string', description: 'Why we are waiting.' }
    },
    required: ['ms']
  },
  {
    name: 'show_caption',
    description: 'Show a concise status caption on the transparent desktop overlay.',
    parameters: {
      text: { type: 'string', description: 'Short status text (under 90 characters).' }
    },
    required: ['text']
  },
  {
    name: 'draw_on_overlay',
    description:
      'Explain by drawing by hand on top of the screen, like someone at a whiteboard. Draw at once from what you know: do not search the web or open anything first, unless asked. (1) A concept or how something works: ONE diagram with nodes and edges, a title, and 2 to 5 short lines in text. Show what really happens, e.g. several servers behind a load balancer, not a row of boxes. (2) Something on the screen: circle, box or arrow, each with target and a short text, in the order you would explain it; send 2 to 6 together in one run_steps. The drawing stays until the user closes it; a new explanation replaces it. When the user is done or says close, hide or clear, use action="clear" (never close a window for that).',
    parameters: {
      action: {
        type: 'string',
        description: 'diagram: a sheet with boxes and arrows. circle, box, arrow: point at something. note: a free note. clear: remove everything drawn.',
        enum: ['diagram', 'circle', 'box', 'arrow', 'note', 'clear']
      },
      target: {
        type: 'string',
        description: 'circle, box, arrow: the visible text of the control that is meant. It is found exactly, so prefer this to x and y.'
      },
      x: { type: 'number', description: 'Without target (0..1000): centre of a circle or note, left of a box, start of an arrow.' },
      y: { type: 'number', description: 'Without target (0..1000): centre of a circle or note, top of a box, start of an arrow.' },
      to_x: { type: 'number', description: 'Arrow without target: where it points (0..1000).' },
      to_y: { type: 'number', description: 'Arrow without target: where it points (0..1000).' },
      width: { type: 'number', description: 'Box or circle without target (0..1000).' },
      height: { type: 'number', description: 'Box or circle without target (0..1000).' },
      title: { type: 'string', description: 'Short title of a diagram.' },
      text: {
        type: 'string',
        description: 'circle, box, arrow, note: under 12 words. diagram: the explanation, one short sentence per line; they appear one after the other.'
      },
      nodes: {
        type: 'array',
        items: { type: 'string' },
        description: 'diagram: up to 9 boxes, "Name" or "Name | few words". Example: ["Client", "Load balancer | picks a free server", "Server 1", "Server 2"]'
      },
      edges: {
        type: 'array',
        items: { type: 'string' },
        description: 'diagram: the arrows, "From -> To" or "From -> To: label of 1 to 3 words". Example: ["Client -> Load balancer: request", "Load balancer -> Server 1", "Load balancer -> Server 2"]'
      },
      keep: { type: 'boolean', description: 'true adds circles, arrows or notes to what is already drawn.' }
    },
    required: ['action']
  },
  {
    name: 'ask_user',
    description: 'Show a compact clarification card on the overlay when a user decision is needed.',
    parameters: {
      title: { type: 'string', description: 'Short card title.' },
      message: { type: 'string', description: 'Clear, concise question for the user.' }
    },
    required: ['title', 'message']
  },
  {
    name: 'stop_session',
    description:
      'Stop listening and end the current Astra Live session when the user naturally says they are done or asks to close/stop Live.',
    parameters: {
      reason: { type: 'string', description: 'Brief reason (e.g. user said they are done).' }
    },
    required: []
  }
];

export const EAR_TOOLS: DesktopToolDefinition[] = [
  {
    name: 'run_task',
    description:
      'Delegate a desktop action or multi-step task to the high-precision Vision Action Brain (e.g. "Open MakeMyTrip and search for Coorg holiday packages", "Check the other screen and click Search").',
    parameters: {
      goal: {
        type: 'string',
        description: 'Clear, complete description of what the user wants done on their desktop.'
      }
    },
    required: ['goal']
  },
  {
    name: 'steer_task',
    description:
      'Pass on what the user says while a desktop task is running: corrections, additions and changes of plan (e.g. "No, use Goibibo instead", "Click the second result", "Look at Monitor 2"). The task keeps its progress.',
    parameters: {
      instruction: {
        type: 'string',
        description: 'What the user said, complete and in their own words.'
      }
    },
    required: ['instruction']
  },
  {
    name: 'stop_task',
    description: 'Immediately stop/abort any currently running desktop action when the user says stop or cancel.',
    parameters: {
      reason: { type: 'string', description: 'Brief reason for stopping.' }
    },
    required: []
  },
  {
    name: 'show_caption',
    description: 'Show a concise one-line status caption below the capsule.',
    parameters: {
      text: { type: 'string', description: 'Short status text (under 90 characters).' }
    },
    required: ['text']
  },
  {
    name: 'stop_session',
    description:
      'End the Astra Live session when the user naturally says they are done or asks to close/stop Live.',
    parameters: {
      reason: { type: 'string', description: 'Brief reason.' }
    },
    required: []
  }
];

/** For the live model: hands work that needs several careful looks to the brain. */
export const LIVE_TOOLS: DesktopToolDefinition[] = [
  ...EAR_TOOLS.filter((t) => ['run_task', 'steer_task', 'stop_task'].includes(t.name)),
  ...DESKTOP_TOOLS
];

function toSchema(p: ToolParameterSchema, upper: boolean): Record<string, unknown> {
  const name = (type: string) => (upper ? type.toUpperCase() : type);
  return {
    type: name(p.type),
    description: p.description,
    ...(p.enum ? { enum: p.enum } : {}),
    ...(p.items?.type === 'string' ? { items: { type: name('string'), ...(p.items.enum ? { enum: p.items.enum } : {}) } } : {}),
    ...(p.items?.type === 'object'
      ? { items: toObjectSchema(p.items.properties, p.items.required, upper) }
      : {})
  };
}

/** JSON schema of a tool's arguments; Gemini spells the type names in capitals. */
export function toObjectSchema(
  properties: Record<string, ToolParameterSchema>,
  required: string[],
  upper = false
): Record<string, unknown> {
  return {
    type: upper ? 'OBJECT' : 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, toSchema(v, upper)])),
    required
  };
}

/** Converts tool definitions into Gemini functionDeclarations format. */
export function toGeminiFunctionDeclarations(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map(({ name, description, parameters, required }) => ({
    name,
    description,
    parameters: toObjectSchema(parameters, required, true)
  }));
}

/** Converts tool definitions into OpenAI Realtime API tools format. */
export function toOpenAIRealtimeTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map(({ name, description, parameters, required }) => ({
    type: 'function',
    name,
    description,
    parameters: toObjectSchema(parameters, required)
  }));
}

/** Converts tool definitions into OpenAI / OpenRouter / Custom Chat Completions tools format. */
export function toOpenAIChatTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map(({ name, description, parameters, required }) => ({
    type: 'function',
    function: { name, description, parameters: toObjectSchema(parameters, required) }
  }));
}

/** Converts tool definitions into Anthropic Claude Messages API tools format. */
export function toAnthropicTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map(({ name, description, parameters, required }) => ({
    name,
    description,
    input_schema: toObjectSchema(parameters, required)
  }));
}
