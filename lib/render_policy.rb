# frozen_string_literal: true

module RenderPolicy
  VERSION = 1
  IDENTIFIER = /\A[A-Za-z_][A-Za-z0-9_-]*\z/

  class CompileError < StandardError
    attr_reader :filename, :line

    def initialize(filename, line, message)
      @filename = filename
      @line = line
      super("#{filename}:#{line}: #{message}")
    end
  end

  def self.compile(source, contracts:, filename: "<scene>")
    unless contracts.is_a?(Hash) && contracts.all? { |scene, passes| valid_contract?(scene, passes) }
      raise ArgumentError, "contracts must map scene identifiers to hashes of pass and input identifiers"
    end

    Compiler.new(contracts, filename).compile(source)
  end

  def self.valid_contract?(scene, passes)
    identifier?(scene) && passes.is_a?(Hash) && passes.all? { |pass, input| identifier?(pass) && identifier?(input) }
  end

  def self.identifier?(value)
    value.is_a?(String) && value.ascii_only? && IDENTIFIER.match?(value)
  end

  private_class_method :valid_contract?, :identifier?

  class Compiler
    def initialize(contracts, filename)
      @contracts = contracts
      @filename = filename
    end

    def compile(source)
      unless source.is_a?(String) && source.encoding.ascii_compatible?
        raise CompileError.new(@filename, 1, "expected source text in an ASCII-compatible encoding")
      end

      scene = nil
      header_line = 1
      passes = {}
      source.each_line.with_index(1) do |line, number|
        raise CompileError.new(@filename, number, "invalid source encoding") unless line.valid_encoding?

        words = line.partition("#").first.split
        next if words.empty?

        if scene.nil?
          scene = parse_header(words, number)
          header_line = number
          next
        end

        pass, input = parse_rule(scene, words, number)
        if passes.key?(pass)
          raise CompileError.new(@filename, number, "duplicate rule for pass #{pass.inspect}")
        end

        passes[pass] = { "input" => input.freeze, "op" => "zero" }.freeze
      end

      parse_header([], header_line) if scene.nil?
      if passes.empty?
        raise CompileError.new(@filename, header_line, "expected at least one skip rule")
      end

      { "version" => VERSION, "scene" => scene.freeze, "passes" => passes.sort.to_h.freeze }.freeze
    end

    private

    def parse_header(words, number)
      keyword, scene, version_keyword, version = words
      unless words.length == 4 && keyword == "scene" && version_keyword == "version"
        raise CompileError.new(@filename, number, "expected 'scene <name> version <number>'")
      end
      unless version == VERSION.to_s
        raise CompileError.new(@filename, number, "unsupported language version #{version.inspect}")
      end
      unless @contracts.key?(scene)
        raise CompileError.new(@filename, number, "unknown scene #{scene.inspect}")
      end

      scene
    end

    def parse_rule(scene, words, number)
      keyword, pass, condition, input, operator, value = words
      unless words.length == 6 && keyword == "skip" && condition == "when" && operator == "is" && value == "zero"
        raise CompileError.new(@filename, number, "expected 'skip <pass> when <input> is zero'")
      end

      expected_input = @contracts.fetch(scene).fetch(pass, nil)
      unless expected_input
        raise CompileError.new(@filename, number, "unknown pass #{pass.inspect} for scene #{scene.inspect}")
      end
      unless input == expected_input
        raise CompileError.new(@filename, number, "pass #{pass.inspect} expects input #{expected_input.inspect}")
      end

      [ pass, input ]
    end
  end

  private_constant :Compiler, :IDENTIFIER
end
