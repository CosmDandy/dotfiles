local api = vim.api
vim.opt.runtimepath:prepend("tools/nvim")
package.loaded["nvim-treesitter"] = { install = function() end }
require("plugins.editor.nvim-treesitter")[1].config()

local function open(count)
	vim.cmd("enew!")
	local buf = api.nvim_get_current_buf()
	local lines = {}
	for i = 1, count, 4 do
		vim.list_extend(lines, { "local function f" .. i .. "()", "  local a = 1", "  return a", "end" })
	end
	api.nvim_buf_set_lines(buf, 0, -1, false, vim.list_slice(lines, 1, count))
	vim.bo.filetype = "lua"
	assert(vim.wait(1000, function()
		return vim.treesitter.highlighter.active[buf] and vim.wo.foldmethod == "expr"
	end))
	local direct = vim.fn.has("nvim-0.13") == 1 and count >= 1000
	assert(vim.wo.foldexpr == (direct and vim.treesitter.foldexpr or "v:lua.vim.treesitter.foldexpr()"))
	assert(vim.wo.foldlevel == 99 and vim.fn.foldclosed(1) == -1)
	return buf
end

local function check(keys, first, second)
	vim.cmd("normal! " .. keys)
	assert(vim.fn.foldclosed(1) == first and vim.fn.foldclosed(5) == second, keys)
end

for _, count in ipairs({ 999, 1000, 4000, 4000 }) do
	local buf = open(count)
	local highlighter = vim.treesitter.highlighter.active[buf]
	check("zc", 1, -1)
	check("zo", -1, -1)
	local original = api.nvim_get_current_win()
	vim.cmd("vsplit")
	local split = api.nvim_get_current_win()
	check("zM", 1, 5)
	api.nvim_set_current_win(original)
	assert(vim.wo.foldlevel == 99 and vim.fn.foldclosed(1) == -1)
	check("zc", 1, -1)
	api.nvim_set_current_win(split)
	assert(vim.wo.foldlevel == 0 and vim.fn.foldclosed(5) == 5)
	check("zR", -1, -1)
	vim.cmd("close")
	assert(vim.fn.foldclosed(1) == 1 and vim.fn.foldclosed(5) == -1)
	check("zo", -1, -1)
	assert(vim.treesitter.highlighter.active[buf] == highlighter)
end
