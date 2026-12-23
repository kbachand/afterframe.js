# frozen_string_literal: true

require "json"
require "minitest/autorun"
require_relative "../lib/afterframe"

class VectorFibersTest < Minitest::Test
  HEADER = "scene compass version 2\nduration 1000\n"
  KEYS = %w[x y z w].map.with_index do |name, index|
    "key #{name} 0 #{index} linear\nkey #{name} 1000 #{index + 1} smooth\n"
  end.join.freeze

  def compile(declarations)
    Afterframe.compile(HEADER + declarations + KEYS, filename: "compass.scene")
  end

  def test_scalar_and_vector_wire_shapes_preserve_component_order_and_repeated_references
    bindings = compile(<<~SOURCE).fetch("fibers")
      fiber x -> gain
      fiber y x -> offset
      fiber x z y -> direction # component order survives track sorting
      fiber w z w x -> tint
    SOURCE
    assert_equal [
      { "track" => "x", "slot" => "gain" },
      { "tracks" => %w[y x], "slot" => "offset" },
      { "tracks" => %w[x z y], "slot" => "direction" },
      { "tracks" => %w[w z w x], "slot" => "tint" }
    ], JSON.parse(JSON.generate(bindings))
    assert_raises(FrozenError) { bindings[1]["tracks"].pop }
    assert_raises(FrozenError) { bindings[2]["tracks"].last.replace("x") }
    assert_raises(FrozenError) { bindings[3]["slot"].replace("miss") }
    assert_equal '[{"track":"x","slot":"gain"}]', JSON.generate(compile("fiber x -> gain\n").fetch("fibers"))
  end

  def test_every_component_and_destination_is_validated_at_the_declaration
    {
      "fiber -> empty" => /expected 'fiber/,
      "fiber x y z w x -> tooMany" => /expected 'fiber/,
      "fiber x y unknown w -> tint" => /unknown fiber track "unknown"/,
      "fiber x y -> gl_color" => /invalid fiber slot/,
      "fiber x y -> bad.path" => /invalid fiber slot/,
      "fiber x y z => output" => /expected 'fiber/,
      "fiber x y -> input" => /duplicate fiber slot/
    }.each do |declaration, pattern|
      error = assert_raises(Afterframe::CompileError) { compile("fiber x -> input\n#{declaration}\n") }
      assert_equal 4, error.line
      assert_match pattern, error.message
    end
  end

  def test_limit_counts_declarations_instead_of_components
    declarations = (1..64).map { |id| "fiber x y z w -> slot#{id}\n" }.join
    assert_equal 64, compile(declarations).fetch("fibers").length
    error = assert_raises(Afterframe::CompileError) { compile(declarations + "fiber x -> extra\n") }
    assert_equal 67, error.line
    assert_match(/exceeds 64 fibers/, error.message)
  end
end
