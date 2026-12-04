require_relative "vision/errors"
require_relative "vision/gate"
require_relative "vision/relay"
require_relative "vision/selenium"
require_relative "vision/playwright"
require_relative "vision/ferrum"
require_relative "vision/frameworks"

module DeltaQa
  # Delta-QA Vision for Ruby: a test (Selenium, Playwright, Ferrum, Capybara, Watir — under Chrome, Chromium or Edge)
  # sends its pages to Delta-QA and reads the verdict.
  #
  #   DeltaQa::Vision.open(driver, id: "checkout", name: "Checkout", commit: sha) do |vision|
  #     vision.check("Cart", ignore: ["#now"])
  #   end
  module Vision
    Size = Relay::Size
    PASSING = %w[NEW PASSED].freeze

    Check = Struct.new(:name, :sizes)
    Results = Struct.new(:test_name, :commit, :commit_url, :launches)

    # Opens a Vision test on the page the test holds — a Selenium driver, a Playwright page, a Ferrum browser or page, a
    # Capybara session, a Watir browser: one launch per size, the page at its own size when none is declared. With a
    # block, the test is closed when the block returns, and its results are returned.
    def self.open(driver, id:, name:, commit:, branch:, tag: nil, base_branch: nil, app: nil, sizes: nil, env: ENV)
      { "id" => id, "name" => name, "commit" => commit }.each { |setting, value| require_text(value, setting) }
      require_branch(branch)
      { "tag" => tag, "base_branch" => base_branch, "app" => app }.each { |setting, value| require_text(value, setting) unless value.nil? }
      gate = Gate.from_environment(env)
      page = page_driver(driver)
      request = {}
      request["appName"] = app unless app.nil?
      request.merge!("testKey" => id, "testName" => name, "commit" => commit, "branch" => branch)
      { "tag" => tag, "baseBranch" => base_branch }.each { |key, value| request[key] = value unless value.nil? }
      test = Test.new(page, Relay::Launches.open(gate, page, request, sizes&.to_a), name, commit)
      return test unless block_given?
      yield test
      # A block that raised keeps its own error: the launches stay open, closed by Delta-QA after its delay.
      test.close
    end

    # The adapter of the object the test holds, recognised by its class: a framework the test did not load is not one.
    def self.page_driver(held)
      return SeleniumPageDriver.new(held) if instance_of_framework?(held, "Selenium::WebDriver::Driver")
      return PlaywrightPageDriver.new(held) if instance_of_framework?(held, "Playwright::Page")
      return FerrumPageDriver.new(held) if instance_of_framework?(held, "Ferrum::Browser") || instance_of_framework?(held, "Ferrum::Page")
      return OnTopPageDriver.capybara(held) if instance_of_framework?(held, "Capybara::Session")
      return OnTopPageDriver.watir(held) if instance_of_framework?(held, "Watir::Browser")
      raise TypeError, "Delta-QA Vision opens a test on a Selenium driver, a Playwright page, a Ferrum browser or page, " \
                       "a Capybara session or a Watir browser, got #{held.class}"
    end

    def self.instance_of_framework?(held, name)
      Object.const_defined?(name) && held.is_a?(Object.const_get(name))
    end
    private_class_method :page_driver, :instance_of_framework?

    def self.require_text(value, setting)
      raise ArgumentError, "The setting #{setting} of a Vision test is a text that is not empty" unless value.is_a?(String) && !value.empty?
    end

    # A launch is always under a branch: the build of a tag or of a detached commit names the branch it is built for.
    def self.require_branch(value)
      return if value.is_a?(String) && !value.empty?

      raise ArgumentError, "The setting branch of a Vision test is required, a text that is not empty — the branch tested, " \
                           "e.g. GITHUB_HEAD_REF or CI_COMMIT_BRANCH; got #{value.inspect}"
    end
    private_class_method :require_text, :require_branch

    # An open Vision test: its checks, then its close, which waits for the verdict and raises when a launch is not passed.
    class Test
      def initialize(driver, launches, name, commit)
        @driver = driver
        @launches = launches
        @name = name
        @commit = commit
        @names = {}
        @closed = nil
        @failure = nil
      end

      # A check of the page: ignore leaves zones out, region looks at one zone alone. A zone is a CSS selector, a locator
      # or an element of the test's framework.
      def check(name, ignore: [], region: nil)
        raise ArgumentError, "A check of the Vision API needs its name, a text that is not empty" unless name.is_a?(String) && !name.empty?
        raise "check after close: this Vision test is closed — open another one" if closed?
        raise DuplicateCheckNameError, name if @names.key?(name)
        @names[name] = true
        Check.new(name, @launches.check(@driver, name, ignore.to_a, region.nil? ? [] : [region]))
      end

      def closed?
        !@closed.nil? || !@failure.nil?
      end

      # Closes the launches and waits for their verdict; a second call gives the same results, or raises the same failure.
      def close
        raise @failure unless @failure.nil?
        return @closed unless @closed.nil?
        begin
          read = @launches.close
        rescue StandardError => e # the failure of the close is kept for a second call, then raised again
          @failure = e
          raise
        end
        results = Results.new(@name, @commit, Relay.commit_url(read[0], @commit), read)
        if read.any? { |launch| !PASSING.include?(launch.result) }
          @failure = TestFailedError.new(results)
          raise @failure
        end
        @closed = results
      end
    end
  end
end
