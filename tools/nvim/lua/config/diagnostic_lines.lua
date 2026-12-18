return function(map)
  local api = vim.api
  local diagnostic = vim.diagnostic
  local lines = diagnostic.handlers.virtual_lines
  local group = api.nvim_create_augroup('diag-vlines-delay', { clear = true })
  local vl_all, vl_auto = true, true
  local windows, sources, spare = {}, {}, {}
  local serial = 0

  local function hide(state, source)
    local ns = state.visible[source]
    if ns then
      lines.hide(ns, state.buf)
      state.visible[source] = nil
      spare[#spare + 1] = ns
    end
  end

  local function clear(win)
    local state = windows[win]
    if not state then
      return
    end
    windows[win] = nil
    if state.timer and not state.timer:is_closing() then
      state.timer:close()
    end
    for source in pairs(state.visible) do
      hide(state, source)
    end
  end

  local function at_cursor(buf, source, data, row)
    local tick = api.nvim_buf_get_changedtick(buf)
    if data.tick ~= tick then
      data.tick, data.rows, data.spans = tick, {}, {}
      local locations = diagnostic.get_namespace(source).user_data.location_ns
      for _, d in ipairs(data.diagnostics) do
        local mark = locations and d._extmark_id and api.nvim_buf_get_extmark_by_id(buf, locations, d._extmark_id, { details = true })
        if not mark or not mark[3] or not mark[3].invalid then
          if mark and mark[3] and (mark[1] ~= d.lnum or mark[2] ~= d.col or mark[3].end_row ~= d.end_lnum) then
            d = vim.tbl_extend('force', d, {
              lnum = mark[1],
              col = mark[2],
              end_lnum = mark[3].end_row,
              end_col = mark[3].end_col,
            })
          end
          local list = data.rows[d.lnum] or {}
          list[#list + 1] = d
          data.rows[d.lnum] = list
          if d.end_lnum and d.end_lnum > d.lnum then
            data.spans[#data.spans + 1] = d
          end
        end
      end
    end
    return data.rows[row] or vim.tbl_filter(function(d)
      return d.lnum < row and row <= d.end_lnum
    end, data.spans)
  end

  local function render(win, state, source, data)
    if not state.ready or not api.nvim_win_is_valid(win) or api.nvim_win_get_buf(win) ~= state.buf then
      return
    end
    local row = api.nvim_win_get_cursor(win)[1] - 1
    local matches = at_cursor(state.buf, source, data, row)
    if #matches == 0 then
      return
    end
    local ns = table.remove(spare)
    if not ns then
      serial = serial + 1
      ns = api.nvim_create_namespace('diag-vlines-delay-' .. serial)
    end
    state.visible[source] = ns
    lines.show(ns, state.buf, matches, { virtual_lines = {} })
    api.nvim__ns_set(diagnostic.get_namespace(ns).user_data.virt_lines_ns, { wins = { win } })
  end

  diagnostic.handlers.cursor_lines = {
    show = function(source, buf, diagnostics)
      if vl_all or not vl_auto then
        return
      end
      buf = buf == 0 and api.nvim_get_current_buf() or buf
      sources[buf] = sources[buf] or {}
      local data = { diagnostics = diagnostics }
      sources[buf][source] = data
      for win, state in pairs(windows) do
        if state.buf == buf then
          render(win, state, source, data)
        end
      end
    end,
    hide = function(source, buf)
      buf = buf == 0 and api.nvim_get_current_buf() or buf
      if sources[buf] then
        sources[buf][source] = nil
        for _, state in pairs(windows) do
          if state.buf == buf then
            hide(state, source)
          end
        end
      end
    end,
  }

  local function show(win, state)
    state.ready = true
    for source, data in pairs(sources[state.buf] or {}) do
      render(win, state, source, data)
    end
  end

  local function track(win, delay)
    clear(win)
    local state = { buf = api.nvim_win_get_buf(win), visible = {} }
    windows[win] = state
    if not delay then
      show(win, state)
      return
    end
    vim.uv.update_time()
    state.timer = vim.defer_fn(function()
      if windows[win] ~= state then
        return
      end
      state.timer = nil
      if win ~= api.nvim_get_current_win() or api.nvim_get_mode().mode:sub(1, 1) ~= 'i' then
        show(win, state)
      end
    end, 500)
  end

  local function apply()
    api.nvim_clear_autocmds { group = group }
    for win in pairs(windows) do
      clear(win)
    end
    sources = {}
    local current = not vl_all and vl_auto
    diagnostic.config { virtual_lines = vl_all, cursor_lines = current }
    if not current then
      return
    end
    for _, win in ipairs(api.nvim_list_wins()) do
      track(win, false)
    end
    api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI', 'BufWinEnter', 'WinEnter' }, {
      group = group,
      callback = function(event)
        local win = api.nvim_get_current_win()
        local state = windows[win]
        if event.event:match '^CursorMoved' or not state or state.buf ~= api.nvim_win_get_buf(win) then
          track(win, true)
        end
      end,
    })
    api.nvim_create_autocmd({ 'InsertLeave', 'CursorHoldI' }, {
      group = group,
      callback = function()
        local win = api.nvim_get_current_win()
        local state = windows[win]
        if state and not state.timer and not state.ready then
          show(win, state)
        end
      end,
    })
    api.nvim_create_autocmd('WinClosed', {
      group = group,
      callback = function(event)
        clear(tonumber(event.match))
      end,
    })
    api.nvim_create_autocmd('BufWipeout', {
      group = group,
      callback = function(event)
        sources[event.buf] = nil
      end,
    })
  end

  map('n', '<leader>tD', function()
    vl_all = not vl_all
    apply()
  end, { desc = '[T]oggle expand all [D]iagnostics' })

  map('n', '<leader>td', function()
    vl_auto = not vl_auto
    if not vl_all then
      apply()
    end
  end, { desc = '[T]oggle auto under-cursor [d]iagnostics' })
end
