local api = vim.api
local data = vim.fn.stdpath("data")
vim.env.XDG_DATA_HOME = vim.fn.tempname()
vim.opt.runtimepath:prepend({ "tools/nvim", data .. "/lazy/snacks.nvim", data .. "/site" })
vim.opt.runtimepath:append(data .. "/lazy/nvim-treesitter")
vim.cmd("filetype plugin indent on")
vim.cmd("set shiftwidth=2 expandtab")
local ts = require("nvim-treesitter")
local install = ts.install
ts.install = function() end
require("plugins.editor.nvim-treesitter")[1].config()
ts.install = install
require("snacks").setup({ picker = require("plugins.ui.snacks").opts.picker })
local search
for _, key in ipairs(require("plugins.navigation.snacks-picker").keys) do
	if key[1] == "<leader>/" then
		search = key[2]
	end
end

local tree = "v:lua.require'nvim-treesitter'.indentexpr()"
local function buffer(ft, count, empty)
	vim.cmd("enew!")
	local buf = api.nvim_get_current_buf()
	local lines = {}
	for i = 1, count do
		lines[i] = ft == "lua" and "local key = true" or "key" .. i .. ": true"
	end
	api.nvim_buf_set_lines(buf, 0, -1, false, lines)
	vim.bo.filetype = ft
	if empty then
		vim.bo.indentexpr = ""
	end
	local native = vim.bo.indentexpr
	assert(vim.wait(1000, function()
		return vim.treesitter.highlighter.active[buf] ~= nil and vim.wo.foldmethod == "expr"
	end))
	local keep = (ft == "lua" or ft == "yaml") and count >= 1000 and not empty
	assert(not keep or native ~= "" and native ~= tree)
	local expr = vim.bo.indentexpr
	assert(keep and expr:sub(-#native) == native or not keep and expr == tree, ft .. ": " .. expr)
	return buf, expr
end

for _, ft in ipairs({ "lua", "yaml", "yaml.ansible", "json" }) do
	for _, count in ipairs({ 999, 1000 }) do
		buffer(ft, count)
		local expr = vim.bo.indentexpr
		api.nvim_buf_set_lines(0, 999, -1, false, count == 999 and { "" } or {})
		assert(vim.bo.indentexpr == expr)
	end
end
buffer("yaml", 1000, true)

local function compare(ft, action, original, changed)
	local samples = { {}, {} }
	for i = 1, 13 do
		for j = 1, 2 do
			local k = (i + j) % 2 + 1
			local start = vim.uv.hrtime()
			local result = (k == 1 and original or changed)()
			local elapsed = (vim.uv.hrtime() - start) / 1e6
			assert(result)
			if i > 2 then
				table.insert(samples[k], elapsed)
			end
		end
	end
	for _, s in ipairs(samples) do
		table.sort(s)
	end
	print(("%s %s median ms: %.3f -> %.3f"):format(ft, action, samples[1][6], samples[2][6]))
end

for _, ft in ipairs({ "yaml", "lua" }) do
	local buf, native = buffer(ft, 1000)
	local yaml = ft == "yaml"
	local block = yaml
			and {
				"---",
				"root:",
				"  - key: '{{ value }}'",
				"    text: |",
				"      body",
				"    folded: >",
				"      more",
				"---",
			}
		or { "local function f()", "  if true then", "    return 1", "  end", "end" }
	local start = 1000 - #block
	local function edit(expr, keys)
		vim.bo.indentexpr = expr
		api.nvim_buf_set_lines(buf, start, -1, false, block)
		api.nvim_win_set_cursor(0, { start + 2, 0 })
		vim.cmd.normal({ args = { keys }, bang = true, mods = { silent = true } })
		assert(vim.v.errmsg == "", vim.v.errmsg)
		return api.nvim_buf_get_lines(buf, start, -1, false)
	end
	local enter = "A\r" .. (yaml and "- next: 1" or "local ok = true") .. "\27"
	local multi = yaml and "o- name: test\rvalue: true\r\4next: 1\27" or "of()\rg()\rend\27"
	vim.fn.setreg("z", yaml and { "  - key: a", "    value: b" } or { "    f()", "    g()" }, "V")
	for _, keys in ipairs({ enter, "ox\27", "Ox\27", '"zp', "=G", multi }) do
		local old, new = edit(tree, keys), edit(native, keys)
		if yaml and keys == multi then
			assert(new[4] == "    value: true" and new[5] == "  next: 1", vim.inspect(new))
		else
			assert(vim.deep_equal(old, new), ft .. ": " .. vim.fn.keytrans(keys))
		end
	end
	compare(ft, "Enter", function()
		return edit(tree, enter)
	end, function()
		return edit(native, enter)
	end)
end

local source = require("snacks.picker.source.lines").lines
for _, count in ipairs({ 999, 1000 }) do
	local buf = buffer("yaml", count)
	api.nvim_buf_set_lines(buf, -5, -1, false, { "", "\t", " \tПривет мир", "  ключ: значение" })
	local highlighter = vim.treesitter.highlighter.active[buf]
	local lines, opts = Snacks.picker.lines, false
	Snacks.picker.lines = function(options)
		opts = options
	end
	search()
	Snacks.picker.lines = lines
	local ctx = { filter = { current_buf = buf } }
	assert(opts.finder and vim.tbl_count(opts) == 1)
	if count == 999 then
		assert(vim.deep_equal(opts.finder(opts, ctx), source(opts, ctx)))
	else
		vim.cmd("new")
		local function original()
			return source({ buf = buf })
		end
		local function changed()
			return opts.finder(opts, ctx)
		end
		local old, new = original(), changed()
		assert(#old == count and #new == count and old[1].highlights)
		for i, item in ipairs(old) do
			item.highlights = nil
			assert(vim.deep_equal(item, new[i]), i)
		end
		compare("yaml", "lines", original, changed)
		vim.cmd("close")
		api.nvim_win_set_cursor(0, { 1, 0 })
		for attempt, options in ipairs({ opts, {}, opts }) do
			local picker = Snacks.picker.lines(options)
			assert(vim.wait(2000, function()
				return picker.shown and not picker:is_active()
			end))
			picker.input.filter.pattern = "мир"
			picker:find({ refresh = false })
			assert(vim.wait(2000, function()
				return not picker:is_active() and #picker:items() == 1
			end))
			assert(picker:items()[1].pos[1] == count - 1)
			picker:show_preview()
			assert(vim.wait(1000, function()
				return picker.preview.win.buf == buf and picker.preview.item == picker:current()
			end))
			if attempt == 1 then
				picker:close()
			else
				picker:action("confirm")
			end
			local expected = attempt == 1 and { 1, 0 } or { count - 1, #" \tПривет " }
			assert(vim.wait(1000, function()
				return api.nvim_get_current_buf() == buf and vim.deep_equal(api.nvim_win_get_cursor(0), expected)
			end))
			api.nvim_win_set_cursor(0, { 1, 0 })
		end
		assert(vim.treesitter.highlighter.active[buf] == highlighter)
		local current = buffer("lua", 999)
		api.nvim_buf_delete(buf, { force = true })
		api.nvim_buf_set_lines(current, 0, 1, false, { 'local word = "мир"' })
		local resumed = Snacks.picker.resume()
		assert(vim.wait(2000, function()
			return resumed.shown and not resumed:is_active() and #resumed:items() == 1
		end))
		local item = resumed:items()[1]
		assert(item.buf == current and item.highlights)
		resumed:close()
	end
end
