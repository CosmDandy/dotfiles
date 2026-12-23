local terminal = "com.superlogical.terminal"
local blocks, sessions, pending, reported = {}, {}, {}, {}
local marker = "\226\129\163"

local function markUnread(ctx)
	local clients = rex.call("client.list")
	if not clients then
		return
	end
	for _, client in ipairs(clients.clients) do
		if
			client.info
			and client.info.kind == "app"
			and client.info.platform == "macos"
			and client.connection_state == "connected"
		then
			for _, session in ipairs(client.session_ids or {}) do
				if session == ctx.session_id then
					local _, err = rex.call("client.perform", {
						client_id = client.client_id,
						session_id = session,
						action = "client.tab.unread",
						args = { block_id = ctx.block_id, unread = true },
						timeout_ms = 1500,
					})
					if err and not reported[client.client_id] then
						rex.log(tostring(err))
						reported[client.client_id] = true
					end
				end
			end
		end
	end
end

local function clean(text)
	return (text or ""):gsub("[%c%s]+", " "):gsub("^ +", ""):gsub(" +$", "")
end

local function clip(text, limit)
	local n = 0
	for i in text:gmatch("()[%z\1-\127\194-\244][\128-\191]*") do
		n = n + 1
		if n == limit then
			if text:sub(i):find("[%z\1-\127\194-\244]", 2) then
				return text:sub(1, i - 1) .. "…"
			end
		end
	end
	return text
end

local function basename(path)
	return (path or ""):match("([^/]+)/*$") or ""
end

local timed = { nix = true, terraform = true, ansible = true, ["ansible-playbook"] = true, scp = true, rsync = true }

local function duration(seconds)
	if seconds < 3600 then
		return math.floor(seconds / 60) .. "m"
	end
	return math.floor(seconds / 3600) .. "h " .. math.floor(seconds / 60) % 60 .. "m"
end

local apps = {
	pi = "pi",
	opencode = "OpenCode",
	terraform = "Terraform",
	nix = "Nix",
	nomad = "Nomad",
	ansible = "Ansible",
	sops = "SOPS",
	docker = "Docker",
	orb = "OrbStack",
	devpod = "DevPod",
	limactl = "Lima",
	tailscale = "Tailscale",
	curl = "curl",
	ssh = "ssh",
	scp = "scp",
	rsync = "rsync",
	git = "Git",
	gh = "GitHub",
	glab = "GitLab",
	nvim = "nvim",
	go = "Go",
	python = "Python",
	node = "Node.js",
	brew = "Homebrew",
	softwareupdate = "Command Line Tools",
	mas = "App Store",
	["apt-get"] = "APT",
	zinit = "zinit",
	uv = "uv",
	psql = "PostgreSQL",
	sqlite3 = "SQLite",
	btop = "btop",
	top = "top",
	zsh = "zsh",
	bash = "bash",
	yazi = "Yazi",
	bat = "bat",
	tmux = "tmux",
	atuin = "Atuin",
	fzf = "fzf",
	jq = "jq",
	direnv = "direnv",
	["ansible-playbook"] = "Ansible",
	gitlab = "GitLab",
	python3 = "Python",
	lima = "Lima",
	npm = "npm",
	npx = "npx",
}
local icons = { deploy = "↑", download = "↓", sync = "⟳" }
local shells = { zsh = true, bash = true, sh = true, fish = true }
local priority = { error = 4, blocked = 3, working = 2, done = 1 }

local function pathOf(id)
	local path = ""
	while true do
		local pane = id:match("^m%d+p%d+/")
		if not pane then
			return path, id
		end
		path, id = path .. pane, id:sub(#pane + 1)
	end
end

local function active(block)
	local path, host = "", nil
	while true do
		local route = block.routes[path] or {}
		host = route.ssh or host
		if not route.focus then
			return path, host, route.location, route.pi
		end
		path = path .. route.focus .. "/"
	end
end

local function leaveMux(block, path)
	local route = block.routes[path]
	if not route or not route.focus then
		return
	end
	route.focus = nil
	for child in pairs(block.routes) do
		if child ~= path and child:sub(1, #path) == path then
			block.routes[child] = nil
		end
	end
	for id, item in pairs(block.records) do
		if item.path ~= path and item.path:sub(1, #path) == path then
			block.records[id] = nil
		end
	end
end

local function update(block, id, record, initial)
	local now = os.time()
	local app = record.effective_app or record.app or ""
	local state = record.state
	local last = block.records[id]
	local path, key = pathOf(id)
	local route = block.routes[path] or {}
	block.routes[path] = route
	if key == "focus" and app == "tmux" then
		route.focus = clean(record.title):match("^m%d+p%d+$")
		return
	end
	if key == "location" and app == "shell" then
		route.location = clean(record.title)
		route.pi = nil
		if not initial then
			leaveMux(block, path)
			for other, item in pairs(block.records) do
				if item.path == path and (item.state == "working" or item.state == "blocked") then
					block.records[other] = nil
				end
			end
		end
		return
	end
	if key == "connection" and (app == "ssh" or app == "devpod") then
		route.ssh = clean(record.title):match(".+")
		if route.ssh and app == "devpod" then
			route.ssh = "󰆧 " .. route.ssh
		end
		return
	end
	if app == "pi" and key == "main" then
		local task = (state == "working" or state == "done") and clean(record.msg) or ""
		if task ~= "" then
			route.pi = "pi · " .. task
		elseif not route.pi or state == "idle" then
			route.pi = "pi"
		end
	end
	if not priority[state] or (initial and state == "done") then
		block.records[id] = nil
		return
	end
	local same = last and last.app == app
	local changed = not same or last.state ~= state
	local started = same and last.started or now
	if state == "working" and changed and (not same or last.state ~= "blocked") then
		started = now
	end
	if app == "shell" and (state == "done" or state == "error") and now - started < 10 then
		block.records[id] = nil
		return
	end
	local item = {
		app = app,
		path = path,
		key = key,
		state = state,
		started = started,
		at = changed and now or last.at,
		progress = record.progress,
		title = clean(record.title),
		msg = clean(record.msg),
	}
	block.records[id] = item
	if changed and not initial and state ~= "working" then
		item.notify = true
	end
	if not changed then
		item.notify = last.notify
	end
	return item.notify
end

local function loadBlock(sid, bid)
	local target = { session_id = sid, block_id = bid }
	local process = rex.call(terminal .. ".process", target) or {}
	local title = rex.call(terminal .. ".title", target) or {}
	local status = rex.call(terminal .. ".program_status", target) or {}
	local block = { records = {}, routes = {}, process = process.foreground, title = title.title }
	for _, record in ipairs(status.records or {}) do
		update(block, record.id or "", record, true)
	end
	blocks[bid] = block
	return block
end

local function context(block)
	local process = block.process or {}
	local cmd = basename(process.argv0 or process.name):gsub("^-", "")
	local title = clean(block.title)
	local location = block.location or ""
	local prod = location:match("^PROD · ") ~= nil
	location = location:gsub("^PROD · ", "")
	local host = block.ssh
	local remote = block.mux or cmd == "ssh" or cmd == "tmux"
	local name
	if remote and title:match("^󰆧 ") then
		local container, task = title:match("^(󰆧 .-) · (pi.*)$")
		host, name = container or title, task or ""
	elseif (remote or cmd == "pi" or cmd == "node" or cmd == "pi-live") and title:match("^pi · ") then
		name = title
	elseif block.mux then
		name = block.pi or (location ~= "" and location or "tmux")
	elseif cmd == "pi" or ((cmd == "node" or cmd == "ssh") and title:match("^π %- ")) then
		local task = title:match("^π %- (.+) %- .+$")
		name = task and "pi · " .. task or "pi"
	elseif cmd == "nvim" then
		name = title:match("^nvim · .+") and title or "nvim"
	elseif shells[cmd] or cmd == "" then
		name = location ~= "" and location or basename(process.cwd)
	else
		name = apps[cmd] or basename(process.script) ~= "" and basename(process.script) or cmd
	end
	return name, prod, host
end

local function showDuration(item)
	return timed[item.app]
		or (item.app == "docker" and item.key == "build")
		or ((item.app == "gh" or item.app == "glab" or item.app == "gitlab") and item.key == "ci")
end

local function caption(block, manual, item, width)
	local name, prod, host = context(block)
	if host then
		prod = prod or host:match("^PROD · ") ~= nil
		host = host:gsub("^PROD · ", "")
		if name ~= "pi" and not name:match("^pi · ") then
			name = ""
		end
	end
	local prefix, suffix = prod and "⚠ PROD · " or "", ""
	if item then
		local app, state = item.app, item.state
		local label = item.key == "upd" and app == "nvim" and "Neovim" or apps[app] or app
		if app == "pi" then
			if state == "working" and item.msg ~= "" and not name:match("^pi · ") then
				name = "pi · " .. item.msg
			elseif not name:match("^pi") then
				name = "pi"
			end
		elseif app ~= "shell" and label ~= "" then
			name = label
			if state == "working" then
				local detail = item.title
				if label == "Ansible" then
					detail = item.msg:match("Task (%d+/%d+)") or item.msg:match("Task (%d+)") or detail
				end
				if detail ~= "" then
					name = name .. " · " .. detail
				end
			end
		end
		local icon = state == "working" and icons[app]
		if icon then
			prefix = icon .. " " .. prefix
		end
		if state == "working" or state == "blocked" then
			local seconds = os.time() - item.started
			if item.progress then
				suffix = " · " .. item.progress .. "%"
			end
			if showDuration(item) and seconds >= 60 then
				suffix = suffix .. " · " .. duration(seconds)
			end
		end
	end
	if manual then
		if prefix == "" or #manual:gsub("[\128-\191]", "") > 115 then
			return manual
		end
		return prefix .. marker .. manual
	end
	if host then
		local container = host:match("^󰆧 ")
		local server = container and host or (prod and "⚠ PROD · " or "󰒋 ") .. host
		if container then
			width = math.max(width, 64)
		end
		if prod then
			prefix = prefix:gsub("⚠ PROD · ", "")
		end
		name = server .. (name ~= "" and " · " .. prefix .. name or "")
		prefix = ""
	end
	if name == "" then
		return ""
	end
	local room = width - #prefix:gsub("[\128-\191]", "") - #suffix:gsub("[\128-\191]", "")
	if room < 4 then
		suffix = item and item.progress and " · " .. item.progress .. "%" or ""
		room = width - #prefix:gsub("[\128-\191]", "") - #suffix:gsub("[\128-\191]", "")
	end
	return prefix .. clip(clean(name), math.max(3, room)) .. suffix .. marker
end

local function render(sid)
	local view = sessions[sid]
	if not view then
		return
	end
	local count, ticking = #view.windows, false
	local width = count <= 4 and 24 or count <= 7 and 18 or count <= 10 and 13 or 9
	for _, window in ipairs(view.windows) do
		local wid = window.window_id
		local default = "Window " .. wid:sub(-8)
		local manual
		if window.label ~= default and window.label:sub(-#marker) ~= marker then
			manual = window.label:match("^.- " .. marker .. "(.+)$") or window.label:gsub(marker, "")
		end
		local selected, best, score = nil, nil, 0
		for _, layer in ipairs(window.layers) do
			for _, pane in ipairs(layer.blocks) do
				if pane.creator_name == terminal then
					local bid = pane.block_id
					local block = blocks[bid] or loadBlock(sid, bid)
					local focused = bid == window.focused_block_id
					local visible = focused and wid == view.active_window_id
					local path, ssh, location, pi = active(block)
					if focused then
						selected = {
							ssh = ssh,
							pi = pi,
							location = location,
							mux = path ~= "",
							title = block.title,
							process = block.process,
						}
					end
					for id, item in pairs(block.records) do
						local current = item.path == path and not item.key:match("^live%-")
						if item.notify then
							if not visible or not current then
								markUnread({ session_id = sid, block_id = bid })
							end
							item.notify = nil
						end
						if
							(item.state == "done" and os.time() - item.at >= 4)
							or (item.state == "error" and current and visible and os.time() - item.at >= 3)
						then
							block.records[id] = nil
						else
							local rank = priority[item.state]
							if current and focused and rank > score then
								best, score = item, rank
							end
							if item.state == "done" or (current and visible and item.state == "error") then
								ticking = true
							end
						end
					end
				end
			end
		end
		if best and not manual and showDuration(best) and (best.state == "working" or best.state == "blocked") then
			ticking = true
		end
		local name = selected and caption(selected, manual, best, width) or manual or ""
		local target = name == "" and default or name
		if target ~= window.label then
			local result, err =
				rex.call("session.set_window_label", { session_id = sid, window_id = wid, label = name })
			if not err then
				window.label = target
				if result.revision == view.revision + 1 then
					view.revision = result.revision
				end
			end
		end
	end
	view.ticking = ticking
end

local batchDelay = 0.08

local function redraw(sid)
	sessions[sid] = rex.call("session.view", { session_id = sid })
	render(sid)
end

local function refresh(sid, notify)
	if not sid then
		return
	end
	local batch = pending[sid]
	if batch then
		batch.dirty = true
		batch.notify = batch.notify or notify
		return
	end
	batch = { dirty = true, notify = notify }
	pending[sid] = batch
	local view = sessions[sid]
	if not notify and not (view and view.recent) then
		rex.after(1 / 60, function()
			if pending[sid] == batch and not batch.notify then
				batch.dirty = false
				redraw(sid)
			end
		end)
	end
	rex.after(batchDelay, function()
		if pending[sid] ~= batch then
			return
		end
		pending[sid] = nil
		if not batch.dirty then
			return
		end
		redraw(sid)
		local current = sessions[sid]
		if current then
			current.recent = true
			rex.after(batchDelay, function()
				current.recent = nil
			end)
		end
	end)
end

rex.on("terminal.program_status_changed", function(ctx, event)
	local block = blocks[ctx.block_id]
	if not block then
		block = loadBlock(ctx.session_id, ctx.block_id)
		block.records[event.id or ""] = nil
	end
	local notify = update(block, event.id or "", event.record, false)
	refresh(ctx.session_id, notify)
end)
rex.on("terminal.program_status_removed", function(ctx, event)
	local block = blocks[ctx.block_id]
	if not block then
		return
	end
	for _, id in ipairs(event.ids) do
		local path, key = pathOf(id)
		if key == "focus" then
			leaveMux(block, path)
		elseif key == "main" and block.routes[path] then
			block.routes[path].pi = nil
		elseif key == "connection" and block.routes[path] then
			block.routes[path].ssh = nil
		end
		local item = block.records[id]
		if item and item.state ~= "done" and item.state ~= "error" then
			block.records[id] = nil
		end
	end
	refresh(ctx.session_id)
end)
rex.on("terminal.process_changed", function(ctx, event)
	local block = blocks[ctx.block_id]
	if block then
		block.process = event.foreground
	end
	refresh(ctx.session_id)
end)
rex.on("terminal.title_changed", function(ctx, event)
	local block = blocks[ctx.block_id]
	if block then
		block.title = event.title
	end
	refresh(ctx.session_id)
end)
rex.on("session_view_changed", function(ctx, event)
	local view = sessions[ctx.session_id]
	if not view or event.revision > view.revision then
		refresh(ctx.session_id)
	end
end)
rex.on("block_removed", function(ctx)
	blocks[ctx.block_id] = nil
end)
rex.on("session_removed", function(ctx)
	sessions[ctx.session_id] = nil
	pending[ctx.session_id] = nil
end)
rex.after(0, function()
	for _, session in ipairs(rex.call("session.list").sessions) do
		refresh(session.session_id)
	end
end)
rex.every(1, function()
	for sid, view in pairs(sessions) do
		if view.ticking and not pending[sid] then
			render(sid)
		end
	end
end)
