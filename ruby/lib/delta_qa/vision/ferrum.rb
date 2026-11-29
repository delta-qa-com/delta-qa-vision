require_relative "relay"
require_relative "resize_wait"

module DeltaQa
  module Vision
    # The page of a Ferrum test (and of Cuprite, which drives Ferrum) as the relay takes it. Ferrum talks Chromium's
    # protocol directly: the adapter evaluates in each frame through Ferrum's frames, a frame of another origin included,
    # holds a frame tag by the protocol (DOM.getFrameOwner), and sends the protocol's commands on the page's own session
    # (Page#command) — Ferrum's, never detached.
    class FerrumPageDriver
      # What Chromium's protocol says, through Ferrum, when the page changed under a call.
      CHANGING = ["Execution context was destroyed", "Cannot find context with specified id", "No node with given id found",
                  "Node with given id does not belong to the document", "Could not find node with given id", "Node is detached",
                  "Frame was detached", "No frame for given id found", "Frame with the given id was not found",
                  "node is not trackable", "There's no context available", "Could not find object with given id"].freeze
      POLL_S = 0.05

      # The page's own session of Chromium's protocol: Ferrum's, which stays.
      class Session
        def initialize(page)
          @page = page
        end

        def send(method, params)
          @page.command(method, **params.transform_keys(&:to_sym))
        end

        # Ferrum's own session stays: the page needs it.
        def close; end
      end

      # A document of the page: the Ferrum frame that evaluates in it, and the protocol's ids of its frame and parent.
      Held = Struct.new(:frame, :id, :parent_id)
      # A frame tag held: the frame of its parent document, and the tag as a remote object of that document.
      Host = Struct.new(:frame, :tag)

      # A Ferrum::Browser follows the page it shows (Cuprite switches windows); a Ferrum::Page is that page.
      def initialize(browser_or_page)
        @target = browser_or_page
      end

      def framework
        "Ferrum"
      end

      def browser
        # "HeadlessChrome/158.0.…", "Chrome/…": the browser at the other end of Ferrum's protocol.
        product = page.command("Browser.getVersion")["product"].to_s
        [!product.match?(/firefox/i) && !product.empty?, product]
      end

      def url
        page.main_frame.evaluate("document.location.href")
      end

      def title
        page.main_frame.evaluate("document.title")
      end

      def documents
        documents = []
        walk(page.command("Page.getFrameTree")["frameTree"], 0, nil, documents)
        documents
      end

      def evaluate(document, function, args)
        document.handle.frame.evaluate(declaration(function), args)
      end

      def host_of(document)
        held = document.handle
        # The parent first: a frame gone by now leaves no handle held in the page.
        parent = frame_of(held.parent_id)
        owner = page.command("DOM.getFrameOwner", frameId: held.id)
        tag = page.command("DOM.resolveNode", backendNodeId: owner["backendNodeId"])["object"]
        Host.new(parent, ::Ferrum::RemoteObject.new(parent, page, tag))
      end

      def evaluate_on(element, function, args)
        on_element = "function (args) {\nreturn (function (#{function.params.join(", ")}) {\n#{function.body}\n}).call(null, this, args);\n}"
        element.frame.evaluate_in(element.tag, on_element, [args], {})
      end

      def release(element)
        page.command("Runtime.releaseObject", objectId: element.tag.remote_id)
      end

      def document_received(document)
        timeout_s = page.timeout
        deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + timeout_s
        loop do
          return unless document.handle.frame.evaluate("document.readyState") == "loading"
          if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
            raise DocumentStillReceivingError.new(document.url, "still loading after the timeout of the browser, #{(timeout_s * 1000).to_i} ms")
          end
          sleep POLL_S
        end
      end

      def open_cdp
        Session.new(page)
      end

      def viewport
        width, height = page.main_frame.evaluate("[window.innerWidth, window.innerHeight]")
        Relay::Size.new(width.to_i, height.to_i)
      end

      # Ferrum and Cuprite emulate the viewport of their pages at the window's size: the size given back is set the same way.
      def resize(size)
        return if viewport == size
        top = page.main_frame
        top.execute(ResizeWait::LISTEN)
        begin
          page.set_viewport(width: size.width, height: size.height)
          begin
            resized = top.evaluate(ResizeWait::RESIZED, timeout: ResizeWait::TIMEOUT_MS / 1000.0)
          rescue ::Ferrum::ScriptTimeoutError
            raise ResizeWait.timed_out(size)
          end
          raise ResizeWait.timed_out(size) unless resized == true
        ensure
          top.execute(ResizeWait::FORGET)
        end
      end

      def zone_selector_sets(zone, kind, function)
        case zone
        when String
          [%(css selector "#{zone}"), in_top(function, "Array.from(document.querySelectorAll(selector))", zone)]
        when Hash
          [zone.inspect, of_locator(zone, function)]
        when ::Ferrum::Node
          of_node(zone, kind, function)
        else
          raise TypeError, "A zone of a Ferrum test is a CSS selector, a locator ({css: \"#cart\"} or {xpath: \"//main\"}) " \
                           "or a Ferrum::Node, got #{zone.inspect}"
        end
      end

      def page_changing?(error)
        return true if error.is_a?(::Ferrum::NodeNotFoundError) || error.is_a?(::Ferrum::NoExecutionContextError)
        error.is_a?(::Ferrum::Error) && CHANGING.any? { |marker| error.message.to_s.include?(marker) }
      end

      private

      def page
        @target.is_a?(::Ferrum::Browser) ? @target.page : @target
      end

      def walk(tree, depth, parent_id, documents)
        frame = tree["frame"]
        url = "#{frame["url"]}#{frame["urlFragment"]}"
        # No document arrived in this frame: its reading would never answer.
        if depth.zero? || !url.empty?
          documents << Relay::PageDocument.new(url, depth, Held.new(depth.zero? ? page.main_frame : frame_of(frame["id"]), frame["id"], parent_id))
        end
        (tree["childFrames"] || []).each { |child| walk(child, depth + 1, frame["id"], documents) }
      end

      def frame_of(id)
        top = page.main_frame
        return top if id == top.id
        frame = page.frame_by(id: id)
        raise ::Ferrum::Error, "Frame was detached: Ferrum holds no frame #{id} of the page any more" if frame.nil?
        frame
      end

      # A locator: one pair, by CSS or by XPath, found in the top document.
      def of_locator(zone, function)
        raise ArgumentError, "A locator zone is one pair, {css: \"#cart\"} or {xpath: \"//main\"}, got #{zone.inspect}" unless zone.size == 1
        how, what = zone.first
        case how.to_sym
        when :css
          in_top(function, "Array.from(document.querySelectorAll(selector))", what)
        when :xpath
          in_top(function, "(() => { const found = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null); " \
                           "return Array.from({ length: found.snapshotLength }, (_, index) => found.snapshotItem(index)); })()", what)
        else
          raise ArgumentError, "A locator zone of a Ferrum test is by css: or xpath:, got #{zone.inspect}"
        end
      end

      # The function called on the elements the expression finds in the top document, the selector its argument.
      def in_top(function, elements, selector)
        page.main_frame.evaluate("function (selector) {\nconst elements = #{elements};\n" \
                                 "return (function (#{function.params.join(", ")}) {\n#{function.body}\n}).call(null, [elements]);\n}", selector)
      end

      # A node is evaluated on in its own document: the capture script names a node of a frame (null).
      def of_node(node, kind, function)
        described = "element #{node.inspect}"
        unless node.page.equal?(page)
          raise ArgumentError, "The zone to #{kind} #{described} is an element of another page: designate the zones on the page of the test"
        end
        begin
          connected = node.evaluate(on_this(Relay.capture("connected")))
        rescue ::Ferrum::Error => e # a node of a document the page replaced designates nothing
          return [described, []] if page_changing?(e)
          raise
        end
        return [described, []] unless connected[0] == true
        [described, node.evaluate(on_this(function))]
      end

      def on_this(function)
        "function () {\nreturn (function (#{function.params.join(", ")}) {\n#{function.body}\n}).call(null, [[this]]);\n}"
      end

      # A function of the page as Ferrum calls it: its declaration, which carries the capture script.
      def declaration(function)
        "function (#{function.params.join(", ")}) {\n#{function.body}\n}"
      end
    end
  end
end
