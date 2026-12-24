export const IPC = {
  // Orb -> Main
  ORB_GET_STATUS: 'orb:get-status',
  ORB_SET_EXPANDED: 'orb:set-expanded',
  ORB_TOGGLE_LISTEN: 'orb:toggle-listen',
  ORB_TOGGLE_PAUSE: 'orb:toggle-pause',
  ORB_STOP_ACTION: 'orb:stop-action',
  ORB_SEND_TEXT: 'orb:send-text',
  ORB_UPDATE_SETTINGS: 'orb:update-settings',
  ORB_RUN_SMOKE_TEST: 'orb:run-smoke-test',
  ORB_OPEN_SETTINGS: 'orb:open-settings',
  ORB_OPEN_HISTORY: 'orb:open-history',
  ORB_SAVE_API_KEY: 'orb:save-api-key',
  ORB_SAVE_ENDPOINT_CONFIG: 'orb:save-endpoint-config',
  ORB_FETCH_BRAIN_MODELS: 'orb:fetch-brain-models',
  ORB_FETCH_LIVE_MODELS: 'orb:fetch-live-models',
  ORB_CHOOSE_LIVE_MODEL: 'orb:choose-live-model',
  ORB_LOCAL_WHISPER_CONTROL: 'orb:local-whisper-control',
  ORB_LOCAL_WHISPER_INSTALL: 'orb:local-whisper-install',
  ORB_PICK_WHISPER_DIR: 'orb:pick-whisper-dir',
  ORB_DOWNLOAD_UPDATE: 'orb:download-update',
  ORB_CHATGPT_SIGNIN: 'orb:chatgpt-signin',
  ORB_STOP_SPEAKING: 'orb:stop-speaking',
  ORB_AUDIO_INPUT: 'orb:audio-input',
  ORB_MIC_PROBLEM: 'orb:mic-problem',
  ORB_CLOSE_APP: 'orb:close-app',
  ORB_DRAG_MOVE: 'orb:drag-move',
  ORB_PRESSING_SHORTCUT: 'orb:pressing-shortcut',
  ORB_SET_SHORTCUT: 'orb:set-shortcut',

  // History viewer -> Main
  HISTORY_LIST: 'history:list',
  HISTORY_READ: 'history:read',
  HISTORY_DELETE: 'history:delete',

  // Welcome -> Main
  WELCOME_COMPLETE: 'welcome:complete',

  // Main -> Orb
  ORB_STATUS_CHANGED: 'orb:status-changed',
  ORB_AUDIO_OUTPUT: 'orb:audio-output',
  ORB_AUDIO_STOP: 'orb:audio-stop',
  ORB_MIC_CONTROL: 'orb:mic-control',

  // Main -> Overlay
  OVERLAY_HIGHLIGHT_BOX: 'overlay:highlight-box',
  OVERLAY_CLICK_RIPPLE: 'overlay:click-ripple',
  OVERLAY_AI_CURSOR: 'overlay:ai-cursor',
  OVERLAY_ANNOTATION: 'overlay:annotation',
  OVERLAY_WHITEBOARD: 'overlay:whiteboard',
  OVERLAY_CAPTION: 'overlay:caption',
  OVERLAY_SHOW_APPROVAL: 'overlay:show-approval',
  OVERLAY_SHOW_CLARIFICATION: 'overlay:show-clarification',
  OVERLAY_CLOSE_CARD: 'overlay:close-card',
  OVERLAY_QUESTION: 'overlay:question',
  OVERLAY_ASK_CLOSE: 'overlay:ask-close',
  OVERLAY_LISTENING: 'overlay:listening',
  OVERLAY_IGNORED: 'overlay:ignored',

  // Overlay -> Main
  OVERLAY_BARS: 'overlay:bars',
  OVERLAY_EMPTY: 'overlay:empty',
  OVERLAY_DRAWING_CLOSED: 'overlay:drawing-closed',
  OVERLAY_QUESTION_CLOSED: 'overlay:question-closed',
  OVERLAY_USE_IGNORED: 'overlay:use-ignored',
  OVERLAY_APPROVAL_REPLY: 'overlay:approval-reply',
  OVERLAY_CLARIFICATION_REPLY: 'overlay:clarification-reply'
} as const;
