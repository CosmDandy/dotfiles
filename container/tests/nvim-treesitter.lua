vim.opt.runtimepath:prepend("tools/nvim")
local calls, installed = {}, {}
local failure
local function task(name, langs)
	table.insert(calls, name)
	return {
		wait = function(_, timeout)
			assert(timeout == 600000)
			table.insert(calls, name .. ":wait")
			if failure == "timeout" then
				error("timeout")
			end
			if langs then
				installed = vim.deepcopy(langs)
			end
			return failure ~= name
		end,
	}
end
package.loaded["nvim-treesitter"] = {
	install = function(langs)
		return task("install", langs)
	end,
	update = function()
		return task("update")
	end,
	get_installed = function(kind)
		assert(kind == "parsers")
		table.insert(calls, "check")
		return failure == "missing" and {} or installed
	end,
}
local spec = require("plugins.editor.nvim-treesitter")[1]
assert(spec.lazy == false and spec.build == nil)
spec.config()
vim.cmd("filetype plugin indent on")
vim.cmd("edit tools/nvim/lua/plugins/editor/lint.lua")
local buf = vim.api.nvim_get_current_buf()
assert(vim.wait(1000, function()
	return vim.treesitter.highlighter.active[buf] and vim.wo.foldmethod == "expr"
end))
assert(vim.wo.foldlevel == 99 and vim.wo.foldexpr == "v:lua.vim.treesitter.foldexpr()")
assert(vim.bo.indentexpr == "v:lua.require'nvim-treesitter'.indentexpr()")
assert(vim.treesitter.language.get_lang("jinja2") == "jinja")
assert(#calls == 0 and not package.loaded["plugins.treesitter"])

vim.treesitter.language.add = function(lang)
	return lang ~= failure
end
for _ = 1, 2 do
	calls = {}
	vim.cmd("TSInstallMissing")
	assert(#installed == 38)
	assert(vim.deep_equal(calls, { "install", "install:wait", "check" }))
end
local sync = require("plugins.treesitter").install
calls = {}
sync(true)
assert(vim.deep_equal(calls, { "install", "install:wait", "update", "update:wait", "check" }))
for _, cause in ipairs({ "install", "update", "timeout", "yaml", "missing" }) do
	calls, failure = {}, cause
	local ok, err = pcall(sync, true)
	assert(not ok)
	if cause == "missing" then
		assert(err:find("Missing Treesitter parsers: python, sql"))
	elseif cause == "yaml" or cause == "timeout" then
		assert(err:find(cause))
	end
	if cause == "install" or cause == "timeout" then
		assert(not vim.list_contains(calls, "update"))
	end
end
