import VideoToolbox
import CoreImage

private func check(_ status:OSStatus, _ operation:String) {
    if status != noErr { fail("\(operation) failed (\(status))") }
}

// VideoToolbox produces AVCC. WebCodecs without a description takes Annex B,
// including the parameter sets with each independently decodable picture.
private func annexB(_ sample:CMSampleBuffer) -> Data {
    guard let format = sample.formatDescription, let block = sample.dataBuffer else { fail("Missing AVC data") }
    let startCode:[UInt8] = [0,0,0,1]
    var result = Data()
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[String:Any]]
    if attachments?.first?[kCMSampleAttachmentKey_NotSync as String] as? Bool != true {
        for index in 0...1 {
            var bytes:UnsafePointer<UInt8>?, size = 0, header:Int32 = 0
            check(CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format,parameterSetIndex:index,
                parameterSetPointerOut:&bytes,parameterSetSizeOut:&size,parameterSetCountOut:nil,
                nalUnitHeaderLengthOut:&header),"AVC parameter set")
            guard let bytes, header == 4 else { fail("Unexpected AVC format") }
            result.append(contentsOf:startCode)
            result.append(bytes,count:size)
        }
    }
    let size = CMBlockBufferGetDataLength(block)
    var offset = 0
    while offset < size {
        var length:UInt32 = 0
        check(CMBlockBufferCopyDataBytes(block,atOffset:offset,dataLength:4,destination:&length),"NAL size")
        offset += 4
        let count = Int(length.bigEndian)
        guard count > 0, count <= size-offset else { fail("Invalid AVC unit") }
        result.append(contentsOf:startCode)
        let base = result.count
        result.count += count
        result.withUnsafeMutableBytes { (bytes:UnsafeMutableRawBufferPointer) in
            check(CMBlockBufferCopyDataBytes(block,atOffset:offset,dataLength:count,
                destination:bytes.baseAddress!+base),"NAL bytes")
        }
        offset += count
    }
    return result
}

struct VideoMode {
    let width:Int32, height:Int32, fps:Int, bitrate:Int
    static let modes = [
        VideoMode(width:660,height:420,fps:15,bitrate:1_200_000),
        VideoMode(width:880,height:560,fps:24,bitrate:2_800_000),
        VideoMode(width:1100,height:700,fps:30,bitrate:5_000_000)
    ]
    func scaled(_ image:CIImage) -> CIImage {
        let scale = CGFloat(width)/1100
        return image.transformed(by:CGAffineTransform(scaleX:scale,y:scale))
            .cropped(to:CGRect(x:0,y:0,width:Int(width),height:Int(height)))
    }
}

final class Encoder {
    let mode:VideoMode
    let session:VTCompressionSession
    let context = CIContext(options:[.cacheIntermediates:false])
    let color = CGColorSpace(name:CGColorSpace.sRGB)!

    init?(_ mode:VideoMode) {
        self.mode = mode
        var encoder:VTCompressionSession?
        let spec = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:true] as CFDictionary
        let attributes = [kCVPixelBufferPixelFormatTypeKey:kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                          kCVPixelBufferIOSurfacePropertiesKey:[:] as CFDictionary] as CFDictionary
        guard VTCompressionSessionCreate(allocator:nil,width:mode.width,height:mode.height,codecType:kCMVideoCodecType_H264,
            encoderSpecification:spec,imageBufferAttributes:attributes,compressedDataAllocator:nil,
            outputCallback:nil,refcon:nil,compressionSessionOut:&encoder) == noErr, let encoder else { return nil }
        session = encoder
        let properties:[CFString:Any] = [
            kVTCompressionPropertyKey_RealTime:true,
            kVTCompressionPropertyKey_AllowFrameReordering:false,
            kVTCompressionPropertyKey_ProfileLevel:kVTProfileLevel_H264_Main_3_1,
            kVTCompressionPropertyKey_MaxKeyFrameInterval:mode.fps,
            kVTCompressionPropertyKey_ExpectedFrameRate:mode.fps,
            kVTCompressionPropertyKey_AverageBitRate:mode.bitrate
        ]
        guard VTSessionSetProperties(session,propertyDictionary:properties as CFDictionary) == noErr,
              VTCompressionSessionPrepareToEncodeFrames(session) == noErr else { return nil }
    }
    deinit { VTCompressionSessionInvalidate(session) }

    // One outstanding request. The caller runs on a private worker queue.
    func encode(_ image:CIImage, key:Bool) -> Data {
        guard let pool = VTCompressionSessionGetPixelBufferPool(session) else { fail("No video pool") }
        var pixel:CVPixelBuffer?
        check(CVPixelBufferPoolCreatePixelBuffer(nil,pool,&pixel),"Video buffer")
        context.render(image,to:pixel!,bounds:image.extent,colorSpace:color)
        let options = [kVTEncodeFrameOptionKey_ForceKeyFrame:key] as CFDictionary
        let pts = CMClockGetTime(CMClockGetHostTimeClock())
        let done = DispatchSemaphore(value:0)
        var data = Data()
        check(VTCompressionSessionEncodeFrame(session,imageBuffer:pixel!,presentationTimeStamp:pts,
            duration:.invalid,frameProperties:options,infoFlagsOut:nil) { status,_,sample in
            guard status == noErr, let sample else { fail("AVC frame dropped (\(status))") }
            data = annexB(sample)
            done.signal()
        },"Encode")
        check(VTCompressionSessionCompleteFrames(session,untilPresentationTimeStamp:pts),"Drain")
        guard done.wait(timeout:.now()+2) == .success else { fail("Encoder timed out") }
        return data
    }
}
