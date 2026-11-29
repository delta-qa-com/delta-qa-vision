require_relative "relay"
require_relative "resize_wait"

module DeltaQa
  module Vision
    # The page of a Playwright test (playwright-ruby-client) as the relay takes it — the steps of the Playwright adapter
    # of the JavaScript SDK: Playwright evaluates in each frame, a frame of another origin included, and opens a session
    # of Chromium's protocol on the page (new_cdp_session), detached once the relay is done with it.
    class PlaywrightPageDriver
      # The Chromium family, as a user agent names it — for a persistent context, which has no browser object.
      CHROMIUM_AGENT = %r{\b(Chrome|Chromium|HeadlessChrome|Edg)/}
      # What Playwright says when the page changed under a call.
      CHANGING = ["Execution context was destroyed", "Frame was detached", "Frame has been detached", "Object doesn't exist"].freeze

      # A session of Chromium's protocol the adapter opened on the page: detached when the relay closes it.
      class Session
        def initialize(session)
          @session = session
        end

        def send(method, params)
          @session.send_message(method, params: params)
        end

        def close
          @session.detach
        end
      end

      def initialize(page)
        @page = page
      end

      def framework
        "Playwright"
      end

      def browser
        browser = @page.context.browser
        if browser.nil?
          # A persistent context has no browser object: its pages tell their engine by their user agent.
          agent = @page.evaluate("() => navigator.userAgent")
          return [CHROMIUM_AGENT.match?(agent) && !agent.include?("Firefox/"), agent]
        end
        type = browser.browser_type.name
        [type == "chromium", "#{type} #{browser.version}"]
      end

      def url
        @page.url
      end

      def title
        @page.title
      end

      def documents
        top = @page.main_frame
        documents = [Relay::PageDocument.new(top.url, 0, top)]
        @page.frames.each do |frame|
          # No document arrived in this frame: its reading would never answer, the page closed included.
          next if frame.equal?(top) || frame.url.empty?
          documents << Relay::PageDocument.new(frame.url, depth_of(frame), frame)
        end
        documents
      end

      def evaluate(document, function, args)
        document.handle.evaluate(source(function), arg: args)
      end

      def host_of(document)
        document.handle.frame_element
      end

      def evaluate_on(element, function, args)
        element.evaluate(source(function), arg: args)
      end

      def release(element)
        element.dispose
      end

      def document_received(document)
        frame = document.handle
        # Without a timeout of its own, the wait is bounded by the navigation timeout of the test.
        frame.wait_for_load_state(state: "domcontentloaded")
      rescue ::Playwright::TimeoutError => e
        raise DocumentStillReceivingError.new(frame.url, e.message)
      end

      def open_cdp
        Session.new(@page.context.new_cdp_session(@page))
      end

      def viewport
        size = @page.viewport_size
        return Relay::Size.new(size[:width].to_i, size[:height].to_i) unless size.nil?
        # A context without a viewport: the page is as large as its window.
        width, height = @page.evaluate("() => [window.innerWidth, window.innerHeight]")
        Relay::Size.new(width.to_i, height.to_i)
      end

      def resize(size)
        return if viewport == size
        @page.evaluate("() => { #{ResizeWait::LISTEN} }")
        begin
          @page.set_viewport_size({ width: size.width, height: size.height })
          begin
            @page.wait_for_function("() => #{ResizeWait::FIRED}", timeout: ResizeWait::TIMEOUT_MS).dispose
          rescue ::Playwright::TimeoutError
            raise ResizeWait.timed_out(size)
          end
        ensure
          @page.evaluate("() => { #{ResizeWait::FORGET} }")
        end
      end

      def zone_selector_sets(zone, kind, function)
        case zone
        when String
          of_locator(@page.locator(zone), "selector \"#{zone}\"", function)
        when ::Playwright::Locator
          raise ArgumentError, "The zone to #{kind} #{zone} is a locator of another page: designate the zones on the page of the test" unless zone.page.equal?(@page)
          of_locator(zone, zone.to_s, function)
        when ::Playwright::ElementHandle
          described = "element #{zone}"
          frame = zone.owner_frame
          return [described, []] if frame.nil?
          raise ArgumentError, "The zone to #{kind} #{described} is an element of another page: designate the zones on the page of the test" unless frame.page.equal?(@page)
          connected = frame.evaluate(source(Relay.capture("connected")), arg: [[zone]])
          return [described, []] unless connected[0] == true
          [described, frame.evaluate(source(function), arg: [[zone]])]
        else
          raise TypeError, "A zone of a Playwright test is a CSS selector, a Locator or an ElementHandle, got #{zone.inspect}"
        end
      end

      def page_changing?(error)
        error.is_a?(::Playwright::Error) && CHANGING.any? { |marker| error.message.to_s.include?(marker) }
      end

      private

      # evaluate_all calls the function with the elements first: they become the one argument of the function.
      def of_locator(locator, described, function)
        [described, locator.evaluate_all("function (elements) { return (#{source(function)})([elements]); }")]
      end

      # A function of the page as Playwright sends it: its source, which carries the capture script.
      def source(function)
        "function (#{function.params.join(", ")}) {\n#{function.body}\n}"
      end

      def depth_of(frame)
        hops = 0
        parent = frame.parent_frame
        until parent.nil?
          hops += 1
          parent = parent.parent_frame
        end
        hops
      end
    end
  end
end
