local a, d = vim.api, vim.diagnostic
local maps = {}
package.loaded["config.keyboard"] = {
	keys = function(t)
		return t
	end,
	map = function(_, k, f)
		maps[k] = f
	end,
}
vim.opt.rtp:prepend("tools/nvim")
vim.o.updatetime = 250
vim.lsp.enable = function() end
dofile("tools/nvim/lua/plugins/editor/lsp.lua")[4].config()
local all, auto = maps["<leader>tD"], maps["<leader>td"]
local function ns(n)
	return a.nvim_create_namespace(n)
end
local x, y = ns("a"), ns("b")
local b = a.nvim_get_current_buf()
local function set(buf, count)
	local l, t = {}, {}
	for i = 1, count do
		l[i] = "hello"
		t[i] = { lnum = i - 1, col = 0, message = "err" .. i }
	end
	a.nvim_buf_set_lines(buf, 0, -1, false, l)
	d.set(x, buf, t)
end
local function wait(n)
	vim.wait(n, function()
		return false
	end, 5)
end
local function move(n, e)
	a.nvim_win_set_cursor(0, { n, 0 })
	a.nvim_exec_autocmds(e or "CursorMoved", {})
end
local function fill(w, n)
	vim.cmd.redraw()
	local v = a.nvim_win_text_height(w, {}).fill
	assert(v == n, ("win %s fill %s expected %s"):format(w, v, n))
end
set(b, 3)
local w = a.nvim_get_current_win()
local h = a.nvim_create_buf(true, false)
set(h, 4)
vim.cmd.vsplit()
local v = a.nvim_get_current_win()
a.nvim_win_set_cursor(v, { 2, 0 })
fill(w, 3)
fill(v, 3)
auto()
fill(w, 3)
all()
fill(w, 0)
auto()
fill(w, 1)
fill(v, 1)
local function count(buf)
	return #a.nvim_buf_get_extmarks(buf, -1, 0, -1, { type = "virt_lines" })
end
assert(count(h) == 0)
local function rows(win, r)
	local seen = 0
	for _, m in ipairs(a.nvim_buf_get_extmarks(b, -1, 0, -1, { type = "virt_lines", details = true })) do
		if vim.tbl_contains(a.nvim__ns_get(m[4].ns_id).wins, win) then
			assert(m[2] == r)
			seen = seen + 1
		end
	end
	assert(seen == 1)
end
rows(w, 0)
rows(v, 1)
d.show(x, 0)
fill(w, 1)
fill(v, 1)
d.set(y, 0, { { lnum = 1, col = 0, message = "current buffer" } })
fill(v, 2)
d.reset(y, 0)
fill(v, 1)
local start = vim.uv.hrtime()
move(2)
assert(vim.wait(1500, function()
	return count(b) == 2
end, 2))
local ms = (vim.uv.hrtime() - start) / 1e6
print("expiry", ms)
assert(ms >= 490)
rows(v, 1)
move(3)
fill(v, 0)
fill(w, 1)
wait(120)
fill(v, 0)
d.set(y, b, { { lnum = 2, col = 1, message = "other" } })
fill(v, 0)
assert(vim.wait(1000, function()
	return count(b) == 3
end))
fill(v, 2)
fill(w, 1)
d.reset(y, b)
fill(v, 1)
fill(w, 1)
rows(w, 0)
rows(v, 2)
d.hide(x, b)
fill(v, 0)
fill(w, 0)
d.show(x, b)
fill(v, 1)
fill(w, 1)
move(2)
wait(300)
move(1)
wait(300)
fill(v, 0)
wait(250)
fill(v, 1)
fill(w, 1)
move(3)
auto()
wait(550)
fill(v, 0)
fill(w, 0)
auto()
fill(v, 1)
move(2)
a.nvim_win_set_buf(v, h)
wait(560)
fill(w, 1)
fill(v, 1)
assert(count(b) == 1)
a.nvim_set_current_win(w)
move(2)
a.nvim_win_close(w, true)
wait(550)
assert(count(b) == 0)
fill(v, 1)
move(2)
all()
wait(550)
fill(v, 4)
assert(vim.o.updatetime == 250)
print("PASS")
