local api = vim.api
local uv = vim.uv or vim.loop
local timers, calls = {}, {}
local new_timer = uv.new_timer
local function tracked_timer()
	local timer = assert(new_timer())
	table.insert(timers, timer)
	return timer
end

local lint = {
	linters = {
		ansible_lint = {},
		tflint = { cmd = "sh", stdin = false },
		yamllint = { cmd = "sh", stdin = true },
	},
	try_lint = function(names)
		local buf = api.nvim_get_current_buf()
		table.insert(calls[buf], names)
	end,
}
package.loaded.lint = lint
uv.new_timer = tracked_timer
dofile("tools/nvim/lua/plugins/editor/lint.lua")[1].config()
uv.new_timer = new_timer
lint.linters_by_ft.yaml = { "yamllint", "tflint" }

local function buffer()
	local buf = api.nvim_create_buf(true, false)
	vim.bo[buf].filetype = "yaml"
	calls[buf] = {}
	return buf
end

local function event(buf, name)
	api.nvim_set_current_buf(buf)
	uv.new_timer = tracked_timer
	api.nvim_exec_autocmds(name, { group = "lint", buffer = buf })
	uv.new_timer = new_timer
end

local a, b = buffer(), buffer()
event(a, "BufReadPost")
event(b, "TextChanged")
event(a, "InsertLeave")
event(b, "TextChanged")
vim.wait(300)
assert(vim.deep_equal(calls[a], { { "yamllint", "tflint" } }), vim.inspect(calls))
assert(vim.deep_equal(calls[b], { { "yamllint" } }), vim.inspect(calls))
assert(api.nvim_get_current_buf() == b)

event(b, "BufWritePost")
event(b, "TextChanged")
event(a, "TextChanged")
vim.wait(300)
assert(vim.deep_equal(calls[a][2], { "yamllint" }), vim.inspect(calls))
assert(vim.deep_equal(calls[b][2], { "yamllint", "tflint" }), vim.inspect(calls))

event(a, "BufWritePost")
api.nvim_buf_delete(a, { force = true })
vim.wait(300)
assert(#calls[a] == 2 and #calls[b] == 2, vim.inspect(calls))
api.nvim_buf_delete(b, { force = true })
assert(#timers == 2, #timers)
for _, timer in ipairs(timers) do
	assert(timer:is_closing(), "lint timer leaked after wipeout")
end
