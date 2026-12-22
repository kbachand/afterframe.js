# frozen_string_literal: true

require "json"
require "minitest/autorun"
require_relative "../lib/render_policy"

class CompilerTest < Minitest::Test
  CONTRACTS = { "gallery" => { "glow" => "glow_strength", "soft-focus" => "blur_radius" } }.freeze

  def test_compiles_different_app_contracts_without_global_registration
    assert_equal({
      "version" => 1,
      "scene" => "gallery",
      "passes" => { "glow" => { "input" => "glow_strength", "op" => "zero" } }
    }, compile("scene gallery version 1\nskip glow when glow_strength is zero"))

    source = "scene showroom version 1\nskip update when active_motions is zero"
    assert_equal({
      "version" => 1,
      "scene" => "showroom",
      "passes" => { "update" => { "input" => "active_motions", "op" => "zero" } }
    }, RenderPolicy.compile(source, contracts: { "showroom" => { "update" => "active_motions" } }))
    assert_compile_error source, 1, 'unknown scene "showroom"'
  end

  def test_sorts_multiple_rules_for_deterministic_json
    header = "scene gallery version 1\n"
    glow = "skip glow when glow_strength is zero\n"
    focus = "skip soft-focus when blur_radius is zero\n"
    first = compile(header + focus + glow)
    second = compile(header + glow + focus)

    assert_equal ["glow", "soft-focus"], first.fetch("passes").keys
    assert_equal JSON.generate(first), JSON.generate(second)
    assert_equal({ "input" => "blur_radius", "op" => "zero" }, first.fetch("passes").fetch("soft-focus"))
  end

  def test_comments_tabs_and_crlf
    source = "# Résolution\r\n\tscene gallery version 1\r\n\r\n\tskip glow when glow_strength is zero # optional effect\r\n"
    assert_equal compile("scene gallery version 1\nskip glow when glow_strength is zero"), compile(source)
  end

  def test_compiled_program_does_not_mutate_or_retain_contract_values
    input = +"activity"
    source = "scene display version 1\nskip refresh when activity is zero"
    program = RenderPolicy.compile(source, contracts: { "display" => { "refresh" => input } })
    input.replace("new_activity")

    assert_equal "activity", program.dig("passes", "refresh", "input")
    assert_raises(FrozenError) { program.dig("passes", "refresh", "input").replace("other") }
  end

  def test_rejects_invalid_source_and_configuration
    assert_compile_error "# Empty", 1, "expected 'scene <name> version <number>'"
    assert_compile_error "# Header follows\nscene gallery version 1", 2, "expected at least one skip rule"
    assert_compile_error "scene gallery version 2", 1, 'unsupported language version "2"'
    assert_compile_error "scene gallery version 1\n# \xFF\n", 2, "invalid source encoding"
    assert_raises(ArgumentError) { RenderPolicy.compile("", contracts: { "invalid scene" => {} }) }
    assert_raises(ArgumentError) { RenderPolicy.compile("", contracts: { "gallery" => { "glow" => :intensity } }) }
  end

  def test_rejects_invalid_rules
    header = "scene gallery version 1\n"
    glow = "skip glow when glow_strength is zero\n"

    assert_compile_error header + "skip update when activity is zero", 2, 'unknown pass "update" for scene "gallery"'
    assert_compile_error header + "skip glow when blur_radius is zero", 2, 'pass "glow" expects input "glow_strength"'
    assert_compile_error header + "skip glow when glow_strength is zero or true", 2, "expected 'skip <pass> when <input> is zero'"
    assert_compile_error header + glow + glow, 3, 'duplicate rule for pass "glow"'
  end

  private

  def compile(source)
    RenderPolicy.compile(source, contracts: CONTRACTS, filename: "example.policy")
  end

  def assert_compile_error(source, line, message)
    error = assert_raises(RenderPolicy::CompileError) { compile(source) }
    assert_equal "example.policy:#{line}: #{message}", error.message
    assert_equal "example.policy", error.filename
    assert_equal line, error.line
  end
end
