require "delegate"
require_relative "selenium"
require_relative "ferrum"

module DeltaQa
  module Vision
    # The frameworks that drive a browser through another one: Capybara through its driver (Selenium, Cuprite), Watir
    # through Selenium. The page is the one of the framework under them; a zone may also be an element of the framework
    # on top, given as the element of the one under it.
    class OnTopPageDriver < SimpleDelegator
      def initialize(name, under, &element_under)
        super(under)
        @name = name
        @element_under = element_under
      end

      def framework
        @name
      end

      def zone_selector_sets(zone, kind, function)
        under = @element_under.call(zone)
        return __getobj__.zone_selector_sets(zone, kind, function) if under.equal?(zone)
        return ["element #{zone.inspect}", []] if under.nil?
        __getobj__.zone_selector_sets(under, kind, function)
      end

      # The page of a Capybara session: Selenium's or Ferrum's, by the driver of the session.
      def self.capybara(session)
        driver = session.driver
        if defined?(::Capybara::Selenium::Driver) && driver.is_a?(::Capybara::Selenium::Driver)
          new("Capybara (Selenium)", SeleniumPageDriver.new(driver.browser)) { |zone| capybara_element(zone) }
        elsif defined?(::Capybara::Cuprite::Driver) && driver.is_a?(::Capybara::Cuprite::Driver)
          new("Capybara (Cuprite)", FerrumPageDriver.new(driver.browser)) { |zone| capybara_element(zone, &:node) }
        else
          raise TypeError, "The Capybara driver #{driver.class} drives no browser Delta-QA Vision can take the page in" \
                           "#{" (rack_test renders no page)" if driver.class.name.to_s.include?("RackTest")}: run the test " \
                           "under the Selenium driver (Chrome, Chromium or Edge) or Cuprite"
        end
      end

      # The page of a Watir browser: Selenium's, the browser's own driver.
      def self.watir(browser)
        new("Watir", SeleniumPageDriver.new(browser.wd)) do |zone|
          next zone unless zone.is_a?(::Watir::Element)
          zone.exists? ? zone.wd : nil
        end
      end

      # A Capybara element as the element of its driver (Cuprite's node as Ferrum's, by the block); any other zone as it is.
      def self.capybara_element(zone)
        return zone unless zone.is_a?(::Capybara::Node::Element)
        block_given? ? yield(zone.native) : zone.native
      end
    end
  end
end
