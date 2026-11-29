module DeltaQa
  module Vision
    # The wait for the page's resize event, the same in every adapter: a listener named on the window, so that the page
    # is left without it on every path, whose promise settles at the first resize event — or at false once forgotten,
    # so that no evaluation stays waiting in the page.
    module ResizeWait
      TIMEOUT_MS = 10_000
      # Statements: listen to the next resize event.
      LISTEN = "window.__deltaQaResized = new Promise((resolve) => { " \
               "window.__deltaQaSettleResize = resolve; " \
               "window.__deltaQaOnResize = () => { window.__deltaQaResizeFired = true; resolve(true); }; " \
               "window.addEventListener('resize', window.__deltaQaOnResize, { once: true }); });".freeze
      # An expression: the promise of the listener, true at the resize event.
      RESIZED = "window.__deltaQaResized".freeze
      # An expression: whether the resize event came.
      FIRED = "window.__deltaQaResizeFired === true".freeze
      # An expression: the promise of the listener, false at the end of the timeout — for a framework that cannot bound
      # an evaluation itself. The timer is named on the window: FORGET clears it, the page keeps none.
      RESIZED_OR_TIMEOUT = "Promise.race([window.__deltaQaResized, " \
                           "new Promise((resolve) => { window.__deltaQaResizeTimer = " \
                           "setTimeout(() => resolve(false), #{TIMEOUT_MS}); })])".freeze
      # Statements: take the listener off and settle its promise.
      FORGET = "if (window.__deltaQaOnResize) window.removeEventListener('resize', window.__deltaQaOnResize); " \
               "if (window.__deltaQaSettleResize) window.__deltaQaSettleResize(false); " \
               "clearTimeout(window.__deltaQaResizeTimer); delete window.__deltaQaResizeTimer; " \
               "delete window.__deltaQaOnResize; delete window.__deltaQaSettleResize; " \
               "delete window.__deltaQaResized; delete window.__deltaQaResizeFired;".freeze

      module_function

      def timed_out(size)
        RuntimeError.new("The page never applied the size #{size}: no resize event came within #{TIMEOUT_MS} ms")
      end
    end
  end
end
