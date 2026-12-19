export interface ToolParameterSchema {
  type: 'string' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  items?: { type: 'string' };
}

export interface DesktopToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameterSchema>;
  required: string[];
}

export const DESKTOP_TOOLS: DesktopToolDefinition[] = [
  {
    name: 'run_steps',
    description:
      'Execute up to 4 quick sequential desktop actions in a single turn (e.g. click an input box, type text, and press enter) to minimize latency. Stops early if any step fails or requires approval.',
    parameters: {
      steps: {
        type: 'array',
        items: { type: 'string' },
        description:
          'JSON-encoded action strings, each like {"tool":"click","args":{"x":500,"y":300,"label":"To City"}} or {"tool":"type_text","args":{"text":"Coorg","submit":true}}.'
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
      'Open or bring to front a Windows desktop application by name (e.g. "chrome", "edge", "notepad", "calculator", "explorer", "vscode", "spotify", "settings"). Always prefer this over clicking taskbar icons.',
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
      'Click a UI element. Prefer passing element_id from the numbered UI controls list [id, role, label, x, y] for exact 0px-error clicks; fall back to normalized (x, y) on 0..1000 if not in the list.',
    parameters: {
      element_id: {
        type: 'number',
        description: 'Preferred: 1-based control ID from the UI controls list [id, role, label, x, y].'
      },
      x: { type: 'number', description: 'Normalized X coordinate (0..1000). Used if element_id is omitted.' },
      y: { type: 'number', description: 'Normalized Y coordinate (0..1000). Used if element_id is omitted.' },
      label: { type: 'string', description: 'Short human-readable name of the UI target being clicked.' },
      button: {
        type: 'string',
        description: 'Mouse button to click. Defaults to "left".',
        enum: ['left', 'right', 'middle']
      },
      double_click: {
        type: 'boolean',
        description: 'Set true to double-click instead of single-click.'
      },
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
      label: { type: 'string', description: 'Human-readable description of what this shortcut does.' },
      needs_review: {
        type: 'boolean',
        description: 'Set true if the hotkey closes apps, deletes data, or submits/sends.'
      },
      reason: { type: 'string', description: 'Brief reason for this shortcut.' }
    },
    required: ['keys']
  },
  {
    name: 'scroll',
    description: 'Scroll vertically or horizontally at a normalized (0..1000) screen position.',
    parameters: {
      x: { type: 'number', description: 'Normalized X coordinate (0..1000).' },
      y: { type: 'number', description: 'Normalized Y coordinate (0..1000).' },
      delta_y: {
        type: 'number',
        description: 'Vertical scroll ticks (positive scrolls down, negative scrolls up).'
      },
      delta_x: {
        type: 'number',
        description: 'Optional horizontal scroll ticks (positive scrolls right).'
      },
      label: { type: 'string', description: 'Short description of the scroll area.' }
    },
    required: ['x', 'y', 'delta_y']
  },
  {
    name: 'drag',
    description: 'Click and drag from one normalized (0..1000) point to another.',
    parameters: {
      from_x: { type: 'number', description: 'Start normalized X (0..1000).' },
      from_y: { type: 'number', description: 'Start normalized Y (0..1000).' },
      to_x: { type: 'number', description: 'End normalized X (0..1000).' },
      to_y: { type: 'number', description: 'End normalized Y (0..1000).' },
      label: { type: 'string', description: 'Short description of the drag action.' }
    },
    required: ['from_x', 'from_y', 'to_x', 'to_y']
  },
  {
    name: 'wait',
    description: 'Wait briefly for a page load or UI transition before acting again.',
    parameters: {
      ms: { type: 'number', description: 'Duration to wait in milliseconds (100..5000).' },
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
      'Use the transparent desktop overlay as an interactive whiteboard to visually explain concepts, draw arrows pointing to screen elements, draw circles/boxes, render flow diagrams, write floating explanation notes, or clear drawings.',
    parameters: {
      action: {
        type: 'string',
        description: 'Type of whiteboard drawing to render.',
        enum: ['arrow', 'circle', 'box', 'note', 'diagram', 'clear']
      },
      x: { type: 'number', description: 'Start/center normalized X (0..1000).' },
      y: { type: 'number', description: 'Start/center normalized Y (0..1000).' },
      to_x: { type: 'number', description: 'Arrow end normalized X (0..1000).' },
      to_y: { type: 'number', description: 'Arrow end normalized Y (0..1000).' },
      width: { type: 'number', description: 'Box/circle width (0..1000).' },
      height: { type: 'number', description: 'Box/circle height (0..1000).' },
      title: { type: 'string', description: 'Optional card/diagram title.' },
      text: { type: 'string', description: 'Label or explanation text (supports newline bullet points).' },
      nodes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Ordered step/node labels for action="diagram" (e.g. ["Voice Ear", "Smart Brain", "Win32 Driver"]).'
      },
      color: { type: 'string', description: 'Optional accent color hex (default "#38BDF8" or "#F97316").' },
      ttl_ms: {
        type: 'number',
        description: 'Auto-fade duration in ms (default 12000; pass 0 to keep until cleared).'
      }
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
      'Immediately interrupt and redirect a currently running desktop task with the user’s new instruction (e.g. "No, use Goibibo instead", "Click the second result", "Look at Monitor 2").',
    parameters: {
      instruction: {
        type: 'string',
        description: 'Updated instruction to immediately pivot the desktop agent.'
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

/** Converts tool definitions into Gemini Live API functionDeclarations format. */
export function toGeminiFunctionDeclarations(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: {
      type: 'OBJECT',
      properties: Object.fromEntries(
        Object.entries(tool.parameters).map(([k, v]) => [
          k,
          {
            type: v.type.toUpperCase(),
            description: v.description,
            ...(v.enum ? { enum: v.enum } : {}),
            ...(v.items ? { items: { type: v.items.type.toUpperCase() } } : {})
          }
        ])
      ),
      required: tool.required
    }
  }));
}

/** Converts tool definitions into OpenAI Realtime API tools format. */
export function toOpenAIRealtimeTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(tool.parameters).map(([k, v]) => [
          k,
          {
            type: v.type,
            description: v.description,
            ...(v.enum ? { enum: v.enum } : {}),
            ...(v.items ? { items: v.items } : {})
          }
        ])
      ),
      required: tool.required
    }
  }));
}

/** Converts tool definitions into OpenAI / OpenRouter / Custom Chat Completions tools format. */
export function toOpenAIChatTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(tool.parameters).map(([k, v]) => [
            k,
            {
              type: v.type,
              description: v.description,
              ...(v.enum ? { enum: v.enum } : {}),
              ...(v.items ? { items: v.items } : {})
            }
          ])
        ),
        required: tool.required
      }
    }
  }));
}

/** Converts tool definitions into Anthropic Claude Messages API tools format. */
export function toAnthropicTools(
  tools: DesktopToolDefinition[] = DESKTOP_TOOLS
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(tool.parameters).map(([k, v]) => [
          k,
          {
            type: v.type,
            description: v.description,
            ...(v.enum ? { enum: v.enum } : {}),
            ...(v.items ? { items: v.items } : {})
          }
        ])
      ),
      required: tool.required
    }
  }));
}
