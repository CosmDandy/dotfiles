local seen, generated = {}, {}
local terminal = "com.superlogical.terminal"

local function piStatus(session, block)
	local result = rex.call(terminal .. ".program_status", { session_id = session, block_id = block })
	if not result then
		return
	end
	for _, record in ipairs(result.records or {}) do
		if (record.app == "pi" or record.effective_app == "pi") and not record.id then
			return record
		end
	end
end

local function refresh(id, initial)
	local view = rex.call("session.view", { session_id = id })
	if not view then
		return
	end
	local numbers = {}
	for index, window in ipairs(view.windows) do
		local marked = window.label:match(" · ○$") ~= nil
		local attention, focusedPi, focusedTerminal = false, false, false
		for _, layer in ipairs(window.layers) do
			for _, block in ipairs(layer.blocks) do
				if block.creator_name == terminal then
					local bid = block.block_id
					local record = piStatus(id, bid)
					local focused = bid == window.focused_block_id
					if focused then
						focusedTerminal, focusedPi = true, record ~= nil
					end
					if record and record.state == "done" then
						if (focused and view.active_window_id == window.window_id) or (initial and not marked) then
							seen[bid] = record.updated_at
						end
						if seen[bid] ~= record.updated_at then
							attention = true
						end
					else
						seen[bid] = nil
						if record and record.state == "blocked" then
							attention = true
						end
					end
				end
			end
		end
		if attention then
			table.insert(numbers, tostring(index))
		end
		local default = "Window " .. window.window_id:sub(-8)
		local name = window.label:gsub(" · ○$", "")
		if name == default or name == generated[window.window_id] or (initial and name == "pi") then
			name = focusedPi and "pi" or default
			if attention and not focusedPi and focusedTerminal then
				local process =
					rex.call(terminal .. ".process", { session_id = id, block_id = window.focused_block_id })
				if process and process.foreground then
					name = process.foreground.name
				end
			end
			generated[window.window_id] = name
		else
			generated[window.window_id] = nil
		end
		if attention then
			name = name .. " · ○"
		end
		if name ~= window.label and #name <= 128 then
			rex.call(
				"session.set_window_label",
				{ session_id = id, window_id = window.window_id, label = name == default and "" or name }
			)
		end
	end
	local label = view.label:gsub(" · ○ %d[%d ]*$", "")
	if #numbers > 0 then
		label = label .. " · ○ " .. table.concat(numbers, " ")
	end
	if label ~= view.label and #label <= 128 then
		rex.call("session.set_label", { session_id = id, label = label })
	end
end

local function changed(ctx)
	refresh(ctx.session_id, false)
end

rex.on("terminal.program_status_changed", changed)
rex.on("session_view_changed", changed)
rex.on("window_removed", function(ctx, event)
	generated[event.window_id] = nil
end)
rex.on("block_removed", function(ctx)
	seen[ctx.block_id] = nil
end)
rex.after(0, function()
	for _, session in ipairs(rex.call("session.list").sessions) do
		refresh(session.session_id, true)
	end
end)
